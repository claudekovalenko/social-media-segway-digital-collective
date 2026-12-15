import { makeDb, usingSupabase, emailFromToken } from './db.js';
import { connect, postgresD1 } from './pg.js';
import { COPY_ORDER, copyPage, finish as finishCopy, compareCounts } from './copy-to-postgres.js';
import { handlePlatform, sendFollowUp } from './platform-routes.js';
import { enrichContact } from './enrich.js';
import { platform, rateLimited, uncount, clientIp, isRealDate, recordId, followUpHandoff } from './platform.js';

// Cloudflare Worker backend for the Faith Journey funnel.
// Static files in public/ are served by Workers Assets; this handles /api/* and /c/*.
// Bindings: DB (D1 database), ADMIN_KEY (secret).

const VALID_STEPS = new Set(['know_god', 'grow_with_god', 'find_church']);
const KNOW_GOD_DECISIONS = new Set(['first_time', 'recommitment']);
const VALID_PATHS = new Set(['join_church', 'start_gathering', 'both', 'not_sure']);
// Where a person is in the follow-up pipeline.
const VALID_LEAD_STATUS = new Set([
  'new', 'contacted', 'following_up', 'in_group', 'connected', 'no_response', 'closed',
]);

// Preselected online small-group times. Each has a fixed capacity; the API
// reports how many spots are left so the funnel can show "3 spots left".
// know_god  -> for people just starting out
// grow_with_god -> for people going through discipleship
// What every creator's page shows unless they set their own link. Gather
// Locally points at our partner for finding a local church.
// An admin may edit a specific creator's links by naming the slug.
const b_slug = (b) => (b && typeof b.slug === 'string' ? b.slug : null);

// Fallbacks in code. Anything an admin saves under "Network defaults" in
// the database view wins over these, so the links can be filled in later
// without a deploy.
const DEFAULT_LINKS = {
  know_god_video_url: '',    // gospel video
  know_god_next_url: '',     // where the button under the gospel video goes
  grow_video_url: '',        // discipleship intro video
  grow_course_url: '',       // discipleship course (the button under it)
  find_church_video_url: '', // "how to find a church" training
  gather_url: '',            // where Gather Locally sends people
  gather_label: 'In partnership with Visitor Reach — helping people find a church home.',
  know_god_cta_label: '',   // the words on each button, if the built-in ones
  grow_cta_label: '',       // are not the right ones
  gather_cta_label: '',
  gather_alt_label: 'Other ways to gather locally',
  gather_alt_url: '',       // a quieter second option under the church finder
};

const SETTING_KEYS = Object.keys(DEFAULT_LINKS);

// A creator can give a YouTube channel, Instagram profile or direct.me
// link-in-bio page as their photo; its page names the profile picture
// (og:image). Reading that page
// costs a second or two, which is far too slow to do while someone waits
// for a page to load. So the resolved image address is kept in the database
// and handed back at once; when it is stale the refresh happens after the
// response has already been sent, and the next visitor gets the new one.
const AVATAR_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function isChannelUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, '');
    if (host === 'instagram.com') return /^\/[\w.]{1,30}\/?$/.test(u.pathname);
    if (host === 'direct.me') return /^\/[\w.-]{1,40}\/?$/.test(u.pathname);
    return host === 'youtube.com'
      && /^\/(@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+)\/?$/.test(u.pathname);
  } catch { return false; }
}

async function readChannelAvatar(url) {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; JesusPeopleNetwork/1.0)', 'accept-language': 'en' },
    });
    if (!res.ok) return null;
    const m = (await res.text()).match(/property="og:image" content="([^"]+)"/);
    // Instagram writes & as &amp; inside the attribute.
    return m ? m[1].replace(/&amp;/g, '&') : null;
  } catch { return null; }
}

// Where to look for a creator's photo, in order: the address they gave, then,
// when that is a YouTube channel, their Instagram profile (from their handle)
// in case YouTube doesn't hand the picture over.
function photoSources(row) {
  const out = [row.avatar_url];
  const handle = String(row.handle || '').trim().replace(/^@/, '');
  let youtube = false;
  try { youtube = new URL(row.avatar_url).hostname.replace(/^(www|m)\./, '') === 'youtube.com'; } catch {}
  if (youtube && /^(?=.*\w)[\w.]{1,30}$/.test(handle)) out.push(`https://www.instagram.com/${handle}/`);
  return out;
}

// Returns straight away. `after` is given any slow refresh work to run once
// the response has gone out, so nobody waits for it.
function avatarFor(row, db, after) {
  if (!row || !row.avatar_url) return row;
  if (!isChannelUrl(row.avatar_url)) { row.avatar_url = row.avatar_url; return row; }
  const age = row.avatar_checked_at ? Date.now() - Date.parse(row.avatar_checked_at) : Infinity;
  // Looked up recently (found or not): no new lookup until it goes stale.
  if (age < AVATAR_MAX_AGE_MS) { row.avatar_url = row.avatar_cached || ''; return row; }
  const sources = photoSources(row);
  const slug = row.slug;
  if (after) {
    after((async () => {
      let found = null;
      for (const source of sources) if (!found) found = await readChannelAvatar(source);
      // Nothing found: keep any older picture, and don't ask again for a while.
      // (A page with no picture can't be told apart from a login or consent
      // wall, so a picture is never dropped here; saving a new photo address
      // is what drops one.)
      const fields = found ? { avatar_cached: found } : {};
      await db.updateCreatorLinks(slug, { ...fields, avatar_checked_at: new Date().toISOString() })
        .catch(() => {});
    })());
  }
  // Until the first refresh lands there is nothing to show, so show nothing
  // rather than a channel address the browser cannot draw.
  row.avatar_url = row.avatar_cached || '';
  return row;
}

async function endorsements(db) {
  const saved = await db.settings().catch(() => ({}));
  try { const a = JSON.parse(saved.endorsements || '[]'); return Array.isArray(a) ? a : []; }
  catch { return []; }
}

async function creatorAliases(db) {
  const saved = await db.settings().catch(() => ({}));
  try { const a = JSON.parse(saved.creator_aliases || '{}'); return a && typeof a === 'object' ? a : {}; }
  catch { return {}; }
}

// A link name already used as a short alias can't become a creator's own
// name: it would take the alias, and that creator's leads, over. Every route
// that creates a link name checks this (register, add account, approve, tier).
const ALIAS_TAKEN = 'That link name is already a short link for another creator.';
async function isAlias(db, slug) {
  return Object.hasOwn(await creatorAliases(db), slug);
}

// The creator a link name opens. A creator's own link name always wins; a
// short alias (/craig for /craigbrown) only answers for names no creator has,
// so a creator's printed link can never send their leads to someone else.
async function creatorForName(db, name) {
  const own = await db.creatorBySlug(name);
  if (own) return own;
  const aliases = await creatorAliases(db);
  return Object.hasOwn(aliases, name) && typeof aliases[name] === 'string' ? db.creatorBySlug(aliases[name]) : null;
}

async function defaultLinks(db) {
  const saved = await db.settings().catch(() => ({}));
  const out = { ...DEFAULT_LINKS };
  for (const key of SETTING_KEYS) if (saved[key]) out[key] = saved[key];
  return out;
}

// Allow the GitHub Pages copy of the front-end to call this API.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-admin-key, x-creator-key',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}

async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function newAccessKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return 'dc_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Who is allowed to see the whole database. ADMIN_EMAILS is a comma-separated
// allow-list checked against a verified Supabase magic-link sign-in; ADMIN_KEY
// is the shared-secret fallback that works with or without Supabase.
// An account is identified by an email or a simple username.
const VALID_IDENTIFIER = /^([^@\s]+@[^@\s]+\.[^@\s]+|[a-z0-9][a-z0-9._-]{2,39})$/;

function adminEmails(env) {
  return new Set(
    String(env.ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

function adminKeyMatches(req, url, env) {
  const key = req.headers.get('x-admin-key') || url.searchParams.get('key');
  if (!key || !env.ADMIN_KEY) return false;
  // constant-time-ish compare
  if (key.length !== env.ADMIN_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ env.ADMIN_KEY.charCodeAt(i);
  return diff === 0;
}

// ---- password login -------------------------------------------------------
// Email + password, checked against ADMIN_LOGINS ("email:password,email:password").
// A successful login gets a signed, expiring token; nothing but the token is
// kept in the browser, and the Worker re-verifies its signature every request.
const SESSION_HOURS = 12;

// Deliberately low so simple accounts can be set up quickly; anything holding
// real people's contact details deserves far more than the minimum.
// Paths a vanity creator URL must never shadow, plus names nobody may claim.
export const RESERVED_PATHS = new Set([
  'index','journey','creators','login','dashboard','admin','creator','beliefs','privacy','terms',
  'api','c','icons','manifest','sw','styles','app','i18n','crm','reveal','assets','static',
  'about','join','signin','signup','register','help','support','contact','faq','blog','network',
  'jesus','god','church','official','staff','team','root','www','mail','info','null','undefined',
  // Every page in public/ (tests/security.mjs checks this list stays complete) and other static names.
  'why','videos','welcome','onboarding','approved-email','unavailable','404','home','logo','fonts',
  'favicon','robots','sitemap','privacy-policy','default',
]);

// A link name that works as /<name>: 3-40 lowercase letters, digits or hyphens,
// no hyphen at either end, and not a page or reserved name. Returns { slug } or { error }.
// A link name to suggest from what an applicant gave as their profile: the
// @name or last part of a profile address (youtube.com/@pastorjoe gives
// pastorjoe, instagram.com/sam.rivera gives sam.rivera), the handle itself,
// or the part of an email before the @. Never the site's own domain.
// public/admin.html has the same rule for its suggestion.
export function nameFromHandle(raw) {
  let h = String(raw || '').trim();
  if (/^(https?:\/\/|www\.)[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/|$)|^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?\//i.test(h)) {
    try {
      const u = new URL(/^https?:\/\//i.test(h) ? h : 'https://' + h);
      const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      // Path words that are never a name: youtube.com/c/Name, linkedin.com/in/name, x.com/name/status/1.
      const GENERIC = new Set(['c', 'channel', 'user', 'in', 'pages', 'profile.php', 'watch', 'share', 'p', 'reel', 'reels', 'status', 'posts', 'videos', 'shorts', 'people', 'pub']);
      h = parts.find((x) => x.startsWith('@')) || parts.find((x) => !GENERIC.has(x.toLowerCase()) && !/^\d+$/.test(x))
        || (parts.length ? '' : u.hostname.replace(/^www\./i, '').split('.')[0]);
    } catch { h = ''; }
  }
  return h.replace(/^@/, '').split('@')[0];
}

export function checkSlug(raw) {
  const slug = String(raw || '').toLowerCase().trim().replace(/^@/, '')
    .replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
  if (slug.replace(/-/g, '').length < 3) return { error: 'Give the creator a link name of at least 3 letters or numbers.' };
  if (RESERVED_PATHS.has(slug)) return { error: 'That link name is reserved.' };
  return { slug };
}

const MIN_PASSWORD = 4;

// Passwords are stored as PBKDF2-SHA256 with a random salt — never in the clear.
const PBKDF2_ROUNDS = 100000;

async function pbkdf2(password, saltBytes) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ROUNDS, hash: 'SHA-256' },
    key, 256
  );
  return new Uint8Array(bits);
}

const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => Uint8Array.from(hex.match(/.{1,2}/g) || [], (b) => parseInt(b, 16));

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ROUNDS}$${toHex(salt)}$${toHex(await pbkdf2(password, salt))}`;
}

async function passwordMatches(password, stored) {
  const [scheme, rounds, salt, hash] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2' || Number(rounds) !== PBKDF2_ROUNDS || !salt || !hash) return false;
  return sameString(toHex(await pbkdf2(password, fromHex(salt))), hash);
}


function adminLogins(env) {
  const out = new Map();
  for (const pair of String(env.ADMIN_LOGINS || '').split(',')) {
    const i = pair.indexOf(':');
    if (i < 1) continue;
    out.set(pair.slice(0, i).trim().toLowerCase(), pair.slice(i + 1).trim());
  }
  return out;
}

function sameString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// The signing secret is whatever secret the deployment already has, so there's
// nothing extra to configure. Tokens die if those secrets are rotated.
// The signing key mixes in something only the server knows about that one
// account — its stored password hash — so a token can't be forged even on a
// deployment with no secrets configured at all.
function sessionSecret(env, accountSecret) {
  return String(env.SESSION_SECRET || env.ADMIN_KEY || 'dc') + '|' + String(accountSecret || '');
}

// What we mix in for a given email: the stored hash for a database account, or
// the configured password for an ADMIN_LOGINS one.
async function accountSecretFor(env, email) {
  const configured = adminLogins(env).get(email);
  if (configured) return 'env:' + configured;
  const account = await makeDb(env).adminByEmail(email).catch(() => null);
  return account ? 'db:' + account.pass_hash : null;
}

async function signSession(env, payload, accountSecret) {
  const secret = sessionSecret(env, accountSecret);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `dcs.${body}.${b64url(new Uint8Array(sig))}`;
}

async function readSession(env, token) {
  if (!token.startsWith('dcs.')) return null;
  const [, body, sig] = token.split('.');
  if (!body || !sig) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(
      atob(body.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)
    )));
    if (!payload.exp || payload.exp < Date.now()) return null;
    const accountSecret = await accountSecretFor(env, payload.email);
    if (!accountSecret) return null;
    // Re-sign the payload and compare: a tampered token can't match.
    if (!sameString(await signSession(env, payload, accountSecret), token)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---- who is asking -------------------------------------------------------
// One place decides identity and tier for every request:
//   admin    full access to everything
//   creator  their own leads only
//   pending  applied to join; signed in but nothing to see yet
async function whoami(req, url, env, db) {
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

  // A session from this site's own login.
  if (bearer.startsWith('dcs.')) {
    const session = await readSession(env, bearer);
    if (!session) return { role: null };
    const account = await db.adminByEmail(session.email).catch(() => null);
    if (account) {
      return {
        role: account.role || 'admin',
        email: account.email,
        name: account.name || null,
        creator_slug: account.creator_slug || null,
      };
    }
    // Configured through ADMIN_LOGINS rather than the accounts table.
    return { role: 'admin', email: session.email, creator_slug: null };
  }

  // A Supabase magic-link / social token.
  if (bearer) {
    const email = await emailFromToken(env, bearer);
    if (email) {
      if (adminEmails(env).has(email.toLowerCase())) return { role: 'admin', email };
      const account = await db.adminByEmail(email).catch(() => null);
      if (account) {
        return {
          role: account.role || 'creator', email: account.email,
          creator_slug: account.creator_slug || null,
        };
      }
      const creator = await db.creatorByEmail(email).catch(() => null);
      if (creator) return { role: 'creator', email, creator_slug: creator.slug };
      return { role: null, email, denied: true };
    }
  }

  // The creator access key issued at signup.
  const creatorKey = req.headers.get('x-creator-key') || '';
  if (creatorKey.startsWith('dc_')) {
    const creator = await db.creatorByKeyHash(await sha256hex(creatorKey)).catch(() => null);
    if (creator) return { role: 'creator', email: null, creator_slug: creator.slug };
  }

  if (adminKeyMatches(req, url, env)) return { role: 'admin', email: null };
  return { role: null };
}

// Kept for the admin-only routes: same answer, in the old shape.
async function isAdmin(req, url, env, db) {
  const me = await whoami(req, url, env, db || makeDb(env));
  if (me.role === 'admin') return { ok: true, email: me.email };
  return { ok: false, email: me.email, denied: me.denied || Boolean(me.role) };
}

// A duplicate slug is the caller's problem; anything else is ours and should say so.
function creatorInsertError(err) {
  const msg = String(err && err.message || err);
  if (/UNIQUE|unique/.test(msg)) {
    return json({ error: /email/i.test(msg)
      ? 'That email already belongs to another creator.'
      : 'That link name is already taken.' }, 409);
  }
  return json({ error: 'Could not create the creator: ' + msg }, 500);
}

// Whoever is given an existing link name gets that creator's leads, so only
// the creator it belongs to (or an account already on it) may take it.
// Returns an error response, or null when the name may be used.
async function slugClaimError(db, slug, email, currentSlug = null) {
  if (RESERVED_PATHS.has(slug) || slug === 'default') return json({ error: 'That link name is reserved.' }, 400);
  // An account keeps the name of the creator it is already on.
  if (currentSlug && slug === currentSlug && await db.creatorBySlug(slug)) return null;
  if (!(await db.creatorBySlug(slug))) {
    // A name already used as a short alias would take that alias over.
    return (await isAlias(db, slug)) ? json({ error: ALIAS_TAKEN }, 409) : null;
  }
  const owner = await db.creatorByEmail(email).catch(() => null);
  if (!owner || owner.slug !== slug) return json({ error: 'That link name belongs to another creator.' }, 409);
  return null;
}

// With a Postgres connection configured (HYPERDRIVE or DATABASE_URL), each
// request gets its own client: Workers can't share a socket between requests,
// so it is opened lazily and closed once the response and any waitUntil work
// are done (Hyperdrive keeps the real connections warm).
//
// DATABASE_MODE decides which database serves the site:
//   (unset) or "d1"  D1 serves everything; Postgres is used only by the copy.
//   "paused"         D1 still serves pages, but saving is paused so a final
//                    copy can run while D1 can't change.
//   "postgres"       Postgres serves everything. Copying is refused from here
//                    on, so nothing can overwrite what Postgres now holds.
function databaseMode(env) {
  const m = String(env.DATABASE_MODE || '').trim().toLowerCase();
  if (m === '' || m === 'd1' || m === 'postgres' || m === 'paused') return m || 'd1';
  // A typo must not quietly mean "D1, copying allowed": pause saving instead,
  // which keeps the data safe and makes the mistake obvious.
  console.error(`DATABASE_MODE "${env.DATABASE_MODE}" is not d1, paused or postgres; treating it as paused.`);
  return 'paused';
}

function withPostgres(env) {
  const mode = databaseMode(env);
  const url = (env.HYPERDRIVE && env.HYPERDRIVE.connectionString) || env.DATABASE_URL;
  if (!url) return { env, done: null, mode, unavailable: mode === 'postgres' };
  let client;
  try {
    client = connect(url, { max: 1 });
  } catch (err) {
    // A bad connection string must not take down a site still served by D1.
    console.error('Postgres connection string rejected:', err.message);
    return { env, done: null, mode, unavailable: mode === 'postgres' };
  }
  return {
    env: { ...env, DB: mode === 'postgres' ? postgresD1(client) : env.DB, D1: env.DB, PG: client },
    done: () => client.end({ timeout: 5 }),
    mode,
  };
}

// While paused, anything that would save something waits; pages still load.
// Signing in and the copy itself stay open so the admin can finish the move.
// Some links save when opened (unsubscribe, email verification, the export's
// audit entry), so they wait too; an unsubscribe must never be lost.
const WRITING_GETS = new Set(['/api/unsubscribe', '/api/verify', '/api/export.csv']);
function savingPaused(req, mode) {
  if (mode !== 'paused' || ['HEAD', 'OPTIONS'].includes(req.method)) return false;
  const p = new URL(req.url).pathname;
  if (req.method === 'GET') return WRITING_GETS.has(p);
  return p.startsWith('/api/') && p !== '/api/admin/login' && p !== '/api/admin/copy-to-postgres';
}

// What a visitor sees when something fails on our side. The detail goes to the
// Worker's log, never to the browser.
// Includes a missing database (3D000) and refused credentials (28000, 28P01).
const CONNECTION_ERROR = /ECONNREFUSED|ENOTFOUND|CONNECT_TIMEOUT|ETIMEDOUT|CONNECTION_(CLOSED|ENDED|DESTROYED)|too many connections|\b(3D000|28000|28P01|57P0[123])\b/i;
function serverError(err) {
  console.error(err && err.stack || err);
  const down = CONNECTION_ERROR.test(String(err && (err.code || '') + ' ' + (err.message || '')));
  return down
    ? json({ error: 'The database is unavailable right now. Please try again in a minute.' }, 503)
    : json({ error: 'Something went wrong on our side. Please try again.' }, 500);
}

export default {
  async fetch(req, rawEnv, ctx) {
    const { env, done, unavailable, mode } = withPostgres(rawEnv);
    if (unavailable) return json({ error: 'The database is unavailable right now. Please try again in a minute.' }, 503);
    if (savingPaused(req, mode)) {
      if (done) try { ctx.waitUntil(done()); } catch { /* no context */ }
      return json({ error: 'We are moving to a new database. Saving is paused for a minute or two; please try again shortly.' }, 503);
    }
    if (!done) return handle(req, env, ctx);
    const pending = [];
    const trackedCtx = {
      waitUntil: (p) => { pending.push(p); try { ctx.waitUntil(p); } catch { /* no context */ } },
      passThroughOnException: () => ctx.passThroughOnException?.(),
    };
    try {
      return await handle(req, env, trackedCtx);
    } finally {
      const close = Promise.allSettled(pending).then(done);
      try { ctx.waitUntil(close); } catch { await close; }
    }
  },
};

async function handle(req, env, ctx) {
  {
    // Background work (photo refresh, enrichment) saves; not while paused.
    const after = databaseMode(env) === 'paused'
      ? () => {}
      : (p) => { try { ctx.waitUntil(p); } catch { /* no context: skip the refresh */ } };
    const url = new URL(req.url);
    const p = url.pathname;
    const db = makeDb(env);
    // Platform routes: events, registration, analytics, export, follow-up.
    // They live in their own module and answer first.
    try {
      const handled = await handlePlatform(req, url, env, db, whoami, hashPassword, signSession,
        accountSecretFor, newAccessKey, sha256hex, defaultLinks, SESSION_HOURS, RESERVED_PATHS);
      if (handled) return handled;
    } catch (err) {
      return serverError(err);
    }

    try {
      if (req.method === 'OPTIONS' && p.startsWith('/api/')) {
        return new Response(null, { status: 204, headers: CORS });
      }

      // Apply to join. This does not create an account: it files an
      // application an admin reviews, which is how creators get added.
      if (p === '/api/apply' && req.method === 'POST') {
        if (rateLimited(`apply:${clientIp(req)}`, 5, 10 * 60_000)) {
          return json({ error: 'Too many attempts. Please try again in a few minutes.' }, 429);
        }
        const b = await req.json().catch(() => ({}));
        if (b.website) return json({ ok: true }, 201); // honeypot
        const email = String(b.email || '').trim().toLowerCase().slice(0, 200);
        const name = String(b.name || '').trim().slice(0, 100);
        if (!name || !/.+@.+\..+/.test(email)) {
          return json({ error: 'A name and a real email address are needed.' }, 400);
        }
        if (!b.agreed) return json({ error: 'Please tick every box before sending this.' }, 400);
        // Which commitments they actually ticked, kept with the application
        // rather than assumed from a single yes.
        const agreed = Array.isArray(b.agreements) ? b.agreements.join(', ').slice(0, 300) : null;
        const platforms = Array.isArray(b.platform) ? b.platform.join(', ').slice(0, 200) : null;
        await db.insertApplication({
          email, name,
          handle: String(b.handle || '').trim().slice(0, 100) || null,
          platform: platforms,
          audience: String(b.audience || '').trim().slice(0, 60) || null,
          topic: String(b.topic || '').trim().slice(0, 100) || null,
          why: String(b.why || '').trim().slice(0, 1000) || null,
          agreements: agreed,
          agreed: true,
        });
        return json({ ok: true }, 201);
      }

      if (p === '/api/creators/register' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const checked = checkSlug(b.slug);
        const slug = checked.slug;
        const name = String(b.name || '').trim().slice(0, 100);
        const mode = b.mode === 'custom' ? 'custom' : 'default';
        const handle = String(b.handle || '').trim().slice(0, 60) || null;
        const topic = String(b.topic || '').trim().slice(0, 60) || null;
        const email = String(b.email || '').trim().toLowerCase().slice(0, 200) || null;
        if (!name) return json({ error: 'slug and name are required' }, 400);
        // A page name like /admin or /why would shadow a site page; a short one would not open as /<name>.
        if (checked.error) return json({ error: checked.error }, 400);
        if (rateLimited(`register:${clientIp(req)}`, 5, 10 * 60_000)) {
          return json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
        }
        if (email && !/.+@.+\..+/.test(email)) return json({ error: 'that email looks wrong' }, 400);
        // One creator per email: sign-in finds a creator by email.
        if (email && await db.creatorByEmail(email).catch(() => null)) {
          return json({ error: 'that link name or email is already taken' }, 409);
        }
        if (await isAlias(db, slug)) return json({ error: ALIAS_TAKEN }, 409);
        // Links get the same check as the links route: web addresses only.
        for (const key of ['know_god_video_url', 'grow_course_url', 'find_church_video_url']) {
          const value = String(b[key] || '').trim();
          if (value && !/^https?:\/\//i.test(value)) return json({ error: 'Links must start with http:// or https://' }, 400);
        }
        // The key is shown once at signup; only its hash is stored.
        const accessKey = newAccessKey();
        const keyHash = await sha256hex(accessKey);
        try {
          await db.createCreator({
            slug, name, email, mode, handle, topic, key_hash: keyHash,
            know_god_video_url: String(b.know_god_video_url || '').trim().slice(0, 500) || null,
            grow_course_url: String(b.grow_course_url || '').trim().slice(0, 500) || null,
            find_church_video_url: String(b.find_church_video_url || '').trim().slice(0, 500) || null,
          });
        } catch {
          return json({ error: 'that link name or email is already taken' }, 409);
        }
        return json({ ok: true, slug, link: `/${slug}`, access_key: accessKey }, 201);
      }

      // Public directory: creators who set a handle, with their topic tag.
      if (p === '/api/directory' && req.method === 'GET') {
        const creators = await db.directory();
        for (const c of creators) avatarFor(c, db, after);
        // The photo bookkeeping stays server-side; the page needs avatar_url only.
        return json({ creators: creators.map(({ avatar_cached, avatar_checked_at, ...c }) => c) });
      }

      // What the dashboard needs to start a magic-link sign-in, if configured.
      // Does this site have an admin account yet? Drives the login page.
      if (p === '/api/admin/status' && req.method === 'GET') {
        const count = await db.countAdmins().catch(() => 0);
        return json({ has_accounts: count > 0 || adminLogins(env).size > 0 });
      }

      // Copy D1 into Postgres, one page per call: {table, after} copies the
      // next page and says where to resume; {finish: true} fixes the id
      // counters and compares row counts. Admins only; safe to repeat.
      if (p === '/api/admin/copy-to-postgres' && req.method === 'POST') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        if (!env.PG || !env.D1) {
          return json({ error: 'Needs both the D1 binding and a Postgres connection (HYPERDRIVE or DATABASE_URL).' }, 400);
        }
        // Once Postgres is live it holds newer data than D1; copying again
        // would overwrite it.
        if (databaseMode(env) === 'postgres') {
          return json({ error: 'Postgres is already live (DATABASE_MODE=postgres); copying from D1 now would overwrite newer data.' }, 409);
        }
        const b = await req.json().catch(() => ({}));
        if (b.finish) {
          await finishCopy(env.PG);
          return json({ ok: true, counts: await compareCounts(env.D1, env.PG) });
        }
        const table = b.table || COPY_ORDER[0];
        if (!COPY_ORDER.includes(table)) return json({ error: 'unknown table', tables: COPY_ORDER }, 400);
        const page = await copyPage(env.D1, env.PG, table, Number(b.after) || 0);
        const next = page.done ? COPY_ORDER[COPY_ORDER.indexOf(table) + 1] || null : table;
        return json({ ...page, next_table: next, next_after: page.done ? 0 : page.after });
      }

      // Create an admin account. The very first one needs the site's admin key
      // (a brand new site has no one to sign in as); after that you must be
      // signed in. An empty accounts table must never mean "anyone may become
      // admin", e.g. during a database switch before accounts are copied.
      if (p === '/api/admin/accounts' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const email = String(b.email || '').trim().toLowerCase();
        const password = String(b.password || '');
        if (!VALID_IDENTIFIER.test(email)) {
          return json({ error: 'Use an email address or a username (letters, numbers, . _ -).' }, 400);
        }
        if (password.length < MIN_PASSWORD) {
          return json({ error: `Use a password of at least ${MIN_PASSWORD} characters.` }, 400);
        }
        const existing = await db.countAdmins();
        if (existing > 0 || adminLogins(env).size > 0) {
          const who = await isAdmin(req, url, env, db);
          if (!who.ok) return json({ error: 'Sign in first to add an account.' }, 401);
        } else if (!adminKeyMatches(req, url, env)) {
          return json({ error: "The first account needs the site's admin key." }, 401);
        }
        if (await db.adminByEmail(email)) {
          return json({ error: 'That email or username already has an account.' }, 409);
        }

        // The first account owns the database. After that an admin chooses the
        // tier: another admin, or a creator tied to their own link.
        const role = existing === 0 ? 'admin'
          : (['admin', 'creator', 'pending'].includes(b.role) ? b.role : 'admin');
        let creatorSlug = null;
        let accessKey = null;

        if (role === 'creator') {
          const checked = checkSlug(b.creator_slug || email.split('@')[0] || '');
          if (checked.error) return json({ error: checked.error }, 400);
          creatorSlug = checked.slug;
          const already = await db.creatorBySlug(creatorSlug);
          // An existing link can only be joined by the creator it belongs to;
          // anyone else would be handed that creator's leads.
          if (already) {
            const owner = await db.creatorByEmail(email).catch(() => null);
            if (!owner || owner.slug !== creatorSlug) {
              return json({ error: 'That link name belongs to another creator.' }, 409);
            }
          } else if (await isAlias(db, creatorSlug)) {
            return json({ error: ALIAS_TAKEN }, 409);
          }
          if (!already) {
            accessKey = newAccessKey();
            try {
              await db.createCreator({
                slug: creatorSlug, name: String(b.name || email).slice(0, 100), email,
                mode: 'default', handle: b.handle || null, topic: b.topic || null,
                key_hash: await sha256hex(accessKey),
                know_god_video_url: null, grow_course_url: null, find_church_video_url: null,
              });
            } catch (err) {
              return creatorInsertError(err);
            }
          }
        }

        await db.insertAdmin(
          email, await hashPassword(password), role, creatorSlug,
          String(b.name || '').slice(0, 100) || null
        );
        const token = await signSession(
          env,
          { email, exp: Date.now() + SESSION_HOURS * 3600 * 1000 },
          await accountSecretFor(env, email)
        );
        return json({
          token, email, role,
          creator_slug: creatorSlug,
          link: creatorSlug ? `/${creatorSlug}` : null,
          access_key: accessKey,
        }, 201);
      }

      // ---- one door for everyone ------------------------------------------
      // Join the network: an application plus a pending account, so the
      // person can sign in and watch for the decision.
      if (p === '/api/auth/signup' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const email = String(b.email || '').trim().toLowerCase();
        const password = String(b.password || '');
        const name = String(b.name || '').trim().slice(0, 100);
        const why = String(b.why || '').trim().slice(0, 2000);
        // `kind` says which form this came from: the full join application,
        // or a plain account request from the sign-in tab. Either way the
        // account starts pending until an admin approves it.
        const kind = b.kind === 'account' ? 'account' : 'application';
        if (!VALID_IDENTIFIER.test(email)) {
          return json({ error: 'Use an email address or a username (letters, numbers, . _ -).' }, 400);
        }
        if (password.length < MIN_PASSWORD) {
          return json({ error: `Use a password of at least ${MIN_PASSWORD} characters.` }, 400);
        }
        if (kind === 'application') {
          if (!name) return json({ error: 'Tell us your name.' }, 400);
          if (why.length < 20) {
            return json({ error: 'Tell us a little about why you want to join.' }, 400);
          }
          // Both agreements are the terms of being listed, so they're checked
          // here rather than trusted to the page.
          if (!b.agreed || !b.understood) {
            return json({
              error: 'Please agree to the statement of faith and the content terms.',
            }, 400);
          }
        }
        if (await db.adminByEmail(email)) {
          return json({ error: 'That email already has an account — sign in instead.' }, 409);
        }
        await db.insertApplication({
          email, name: name || email, why: why || '(asked for an account from the sign-in page)',
          handle: String(b.handle || '').trim().slice(0, 60) || null,
          platform: String(b.platform || '').trim().slice(0, 200) || null,
          audience: String(b.audience || '').trim().slice(0, 60) || null,
          topic: String(b.topic || '').trim().slice(0, 60) || null,
          agreed: kind === 'application',
        });
        await db.insertAdmin(email, await hashPassword(password), 'pending', null, name);
        const token = await signSession(
          env,
          { email, exp: Date.now() + SESSION_HOURS * 3600 * 1000 },
          await accountSecretFor(env, email)
        );
        return json({ token, email, role: 'pending' }, 201);
      }

      // Who am I, and what may I see?
      if (p === '/api/auth/me' && req.method === 'GET') {
        const me = await whoami(req, url, env, db);
        // A real Google / magic-link sign-in for an email nobody has given
        // access to: say so, with the email, so the sign-in page can explain.
        if (!me.role && me.denied) return json({ error: 'That account does not have access.', email: me.email }, 403);
        if (!me.role) return json({ error: 'unauthorized' }, 401);
        return json({
          email: me.email, name: me.name || null,
          role: me.role, creator_slug: me.creator_slug || null,
        });
      }

      // Change your own password: current password + new one. Only for an
      // account signed in with its password (not the admin key, a creator
      // access key, or a login configured in ADMIN_LOGINS). Changing it ends
      // every other sign-in for that account, because sessions are signed
      // with the password hash; a fresh one is returned.
      if (p === '/api/auth/password' && req.method === 'POST') {
        const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
        const session = bearer.startsWith('dcs.') ? await readSession(env, bearer) : null;
        const account = session ? await db.adminByEmail(session.email) : null;
        if (!account) return json({ error: 'Sign in with your email and password first.' }, 401);
        // Also set in ADMIN_LOGINS: that password signs its sessions, so a
        // change here would not end them. Changed where it is configured.
        if (adminLogins(env).has(account.email)) {
          return json({ error: 'This sign-in is configured on the server; change it there.' }, 400);
        }
        const b = await req.json().catch(() => null);
        if (!b || typeof b.current_password !== 'string' || typeof b.new_password !== 'string') {
          return json({ error: 'Send current_password and new_password.' }, 400);
        }
        const current = b.current_password;
        const next = b.new_password;
        if (!next.trim() || [...next].length < 8 || [...next].length > 200) {
          return json({ error: 'Use a new password of 8 to 200 characters.' }, 400);
        }
        if (next === current) return json({ error: 'Choose a password different from the current one.' }, 400);
        // Every attempt is counted before the (slow) check, so guesses sent all
        // at once can't slip past; a right password takes its count back. 5
        // wrong per account and 10 per address in 15 minutes.
        const WINDOW = 15 * 60_000;
        const byAccount = `pwfail:${account.email}`;
        const byAddress = `pwfail:${clientIp(req)}`;
        const overAccount = rateLimited(byAccount, 5, WINDOW);
        const overAddress = rateLimited(byAddress, 10, WINDOW);
        if (overAccount || overAddress) {
          return json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
        }
        if (!(await passwordMatches(current, account.pass_hash))) {
          return json({ error: 'Your current password is not right.' }, 400);
        }
        uncount(byAccount);
        uncount(byAddress);
        // Only if nobody changed it since it was checked.
        if (!(await db.changeAccountPassword(account.email, account.pass_hash, await hashPassword(next)))) {
          return json({ error: 'Your password was just changed elsewhere. Sign in again.' }, 409);
        }
        await platform(env.DB).audit(account.email, 'account.password_changed', account.email, null).catch(() => {});
        const token = await signSession(
          env,
          { email: account.email, exp: Date.now() + SESSION_HOURS * 3600 * 1000 },
          await accountSecretFor(env, account.email)
        );
        return json({ ok: true, token });
      }

      // Applications waiting on a decision.
      if (p === '/api/admin/applications' && req.method === 'GET') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        return json({ applications: await db.applications() });
      }

      // Approve or decline one. Approving creates the creator and lifts the
      // applicant's account to the creator tier.
      if (p.startsWith('/api/admin/applications/') && req.method === 'POST') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const [, , , , id, action] = p.split('/');
        const application = await db.applicationById(Number(id));
        if (!application) return json({ error: 'not found' }, 404);

        if (action === 'decline') {
          await db.reviewApplication(application.id, 'declined', who.email);
          return json({ ok: true, status: 'declined' });
        }
        if (action !== 'approve') return json({ error: 'unknown action' }, 400);

        const b = await req.json().catch(() => ({}));
        const asRole = b.role === 'admin' ? 'admin' : 'creator';

        // Approving as an admin grants the whole database and needs no link.
        if (asRole === 'admin') {
          await db.setAccountRole(application.email, 'admin', null);
          await db.reviewApplication(application.id, 'approved', who.email);
          return json({ ok: true, status: 'approved', role: 'admin' });
        }

        const checked = checkSlug(b.slug ? String(b.slug).trim().replace(/^@/, '')
          : nameFromHandle(application.handle) || nameFromHandle(application.name) || nameFromHandle(application.email));
        if (checked.error) return json({ error: checked.error }, 400);
        const slug = checked.slug;
        const taken = await slugClaimError(db, slug, application.email);
        if (taken) return taken;
        let accessKey = null;
        if (!(await db.creatorBySlug(slug))) {
          accessKey = newAccessKey();
          try {
            await db.createCreator({
              slug, name: application.name, email: application.email, mode: 'default',
              handle: application.handle, topic: application.topic,
              key_hash: await sha256hex(accessKey),
              know_god_video_url: null, grow_course_url: null, find_church_video_url: null,
            });
          } catch (err) {
            return creatorInsertError(err);
          }
        }
        await db.setAccountRole(application.email, 'creator', slug);
        await db.reviewApplication(application.id, 'approved', who.email);
        return json({
          ok: true, status: 'approved', role: 'creator', slug,
          link: `/${slug}`, access_key: accessKey,
        });
      }

      // Network-wide defaults, editable by an admin.
      if (p === '/api/admin/settings' && req.method === 'POST') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const b = await req.json().catch(() => ({}));
        for (const key of SETTING_KEYS) {
          if (b[key] === undefined) continue;
          const value = String(b[key] || '').trim().slice(0, 500);
          // gather_label is prose; the rest must be real links.
          if (value && key.endsWith('_url') && !/^https?:\/\//i.test(value)) {
            return json({ error: 'Links must start with http:// or https://' }, 400);
          }
          await db.setSetting(key, value);
        }
        return json({ ok: true, defaults: await defaultLinks(db) });
      }

      // Admin check: what does the Worker actually get from a channel page?
      if (p === '/api/admin/avatar-test' && req.method === 'GET') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const target = url.searchParams.get('url') || '';
        const out = { target, resolved: null, status: null, bytes: 0, og: null, error: null };
        try {
          const res = await fetch(target, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; JesusPeopleNetwork/1.0)', 'accept-language': 'en' }, redirect: 'follow' });
          out.status = res.status; out.final_url = res.url;
          const html = await res.text();
          out.bytes = html.length;
          out.og = (html.match(/property="og:image" content="([^"]+)"/) || [])[1] || null;
          out.head = html.slice(0, 300);
        } catch (err) { out.error = String(err && err.message || err); }
        out.resolved = await readChannelAvatar(target);
        return json(out);
      }

      // Endorsements: the quiet strip at the foot of the home page.
      // GET is public; POST { endorsements: [{ name, org, url }] } replaces the list.
      if (p === '/api/endorsements' && req.method === 'GET') {
        return json({ endorsements: await endorsements(db) });
      }
      if (p === '/api/admin/endorsements' && req.method === 'POST') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const b = await req.json().catch(() => ({}));
        const link = (v) => (/^https?:\/\//i.test(String(v || '')) ? String(v).trim().slice(0, 300) : '');
        const list = (Array.isArray(b.endorsements) ? b.endorsements : []).slice(0, 20).map((e) => ({
          name: String(e.name || '').trim().slice(0, 80),
          org: String(e.org || '').trim().slice(0, 80),
          person: String(e.person || '').trim().slice(0, 80),
          logo: link(e.logo),
          url: link(e.url),
        })).filter((e) => e.name || e.org);
        await db.setSetting('endorsements', JSON.stringify(list));
        return json({ ok: true, endorsements: list });
      }

      // Short links: POST { alias: "craig", slug: "craigbrown" } adds one,
      // POST { alias: "craig", slug: null } removes it. GET lists them.
      if (p === '/api/admin/aliases') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const aliases = await creatorAliases(db);
        if (req.method === 'POST') {
          const b = await req.json().catch(() => ({}));
          const alias = String(b.alias || '').toLowerCase().trim();
          if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(alias)) return json({ error: 'Alias must be letters, numbers, or dashes.' }, 400);
          if (RESERVED_PATHS.has(alias)) return json({ error: 'That name is reserved.' }, 400);
          // Removing an alias always works; adding one can't cover a creator's own link.
          if (b.slug && await db.creatorBySlug(alias).catch(() => null)) return json({ error: 'A creator already has that link.' }, 409);
          if (b.slug) {
            const target = String(b.slug).toLowerCase().trim();
            if (!(await db.creatorBySlug(target).catch(() => null))) return json({ error: 'No creator with that link name.' }, 404);
            aliases[alias] = target;
          } else {
            delete aliases[alias];
          }
          await db.setSetting('creator_aliases', JSON.stringify(aliases));
          // A sign-up for the same name may have landed in the meantime; that
          // creator's own link wins, so the alias is taken back out.
          if (b.slug && await db.creatorBySlug(alias).catch(() => null)) {
            const now = await creatorAliases(db);
            delete now[alias];
            await db.setSetting('creator_aliases', JSON.stringify(now));
            return json({ error: 'A creator already has that link.' }, 409);
          }
        }
        return json({ ok: true, aliases });
      }

      // Set a new password for an account. Admins only — this is how a
      // forgotten password gets fixed without touching the database.
      if (p === '/api/admin/accounts/password' && req.method === 'POST') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const b = await req.json().catch(() => ({}));
        const email = String(b.email || '').trim().toLowerCase();
        const password = String(b.password || '');
        if (password.length < MIN_PASSWORD) {
          return json({ error: `Use a password of at least ${MIN_PASSWORD} characters.` }, 400);
        }
        const account = await db.adminByEmail(email);
        if (!account) return json({ error: 'not found' }, 404);
        await db.setAccountPassword(email, await hashPassword(password));
        return json({ ok: true, email });
      }

      // Change an existing account's tier. Admins only, and an admin can't
      // strip their own access by accident.
      if (p === '/api/admin/accounts/role' && req.method === 'POST') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) return json({ error: 'unauthorized' }, 401);
        const b = await req.json().catch(() => ({}));
        const email = String(b.email || '').trim().toLowerCase();
        const role = ['admin', 'creator', 'pending'].includes(b.role) ? b.role : null;
        if (!role) return json({ error: 'unknown tier' }, 400);
        if (who.email && email === who.email.toLowerCase() && role !== 'admin') {
          return json({ error: "You can't remove your own admin access." }, 400);
        }
        const account = await db.adminByEmail(email);
        if (!account) return json({ error: 'not found' }, 404);

        let slug = account.creator_slug || null;
        // An existing creator keeps its link name even if it predates today's
        // rules; a stored name with no creator behind it is checked like a new one.
        const keepsSlug = slug && slug !== 'default' && !RESERVED_PATHS.has(slug)
          && (!b.creator_slug || b.creator_slug === slug) && Boolean(await db.creatorBySlug(slug));
        if (role === 'creator' && !keepsSlug) {
          const checked = checkSlug(b.creator_slug || slug || email.split('@')[0] || '');
          if (checked.error) return json({ error: checked.error }, 400);
          slug = checked.slug;
        }
        if (role === 'creator') {
          const taken = await slugClaimError(db, slug, email, account.creator_slug);
          if (taken) return taken;
          if (!(await db.creatorBySlug(slug))) {
            try {
              await db.createCreator({
                slug, name: account.name || email, email, mode: 'default',
                handle: null, topic: null, key_hash: await sha256hex(newAccessKey()),
                know_god_video_url: null, grow_course_url: null, find_church_video_url: null,
              });
            } catch (err) {
              return creatorInsertError(err);
            }
          }
        }
        if (role !== 'creator') slug = null;
        await db.setAccountRole(email, role, slug);
        return json({ ok: true, email, role, creator_slug: slug });
      }

      // A creator sets the links their own page uses. Blank means "use the
      // network's default", so clearing a field is a real action.
      if (p === '/api/creator/links' && (req.method === 'POST' || req.method === 'PATCH')) {
        const me = await whoami(req, url, env, db);
        if (me.role !== 'creator' && me.role !== 'admin') {
          return json({ error: 'unauthorized' }, 401);
        }
        const b = await req.json().catch(() => ({}));
        // An admin names the creator in the body; a creator edits their own.
        const slug = (me.role === 'admin' && b_slug(b)) || me.creator_slug;
        if (!slug) return json({ error: 'This account has no creator link.' }, 400);
        const fields = {};
        for (const key of ['know_god_video_url', 'know_god_next_url', 'grow_video_url', 'grow_course_url', 'find_church_video_url', 'gather_url', 'gather_alt_url', 'back_url', 'avatar_url']) {
          if (b[key] === undefined) continue;
          const value = String(b[key] || '').trim().slice(0, 500);
          if (value && !/^https?:\/\//i.test(value)) {
            return json({ error: 'Links must start with http:// or https://' }, 400);
          }
          fields[key] = value || null;
        }
        // The name shown on the page ("Shared by …") can be set the same way.
        if (b.name !== undefined) fields.name = String(b.name || '').trim().slice(0, 100) || null;
        if (b.back_label !== undefined) fields.back_label = String(b.back_label || '').trim().slice(0, 60) || null;
        if (b.gather_alt_label !== undefined) fields.gather_alt_label = String(b.gather_alt_label || '').trim().slice(0, 80) || null;
        // What each button says, in the creator's own words.
        for (const key of ['know_god_cta_label', 'grow_cta_label', 'gather_cta_label']) {
          if (b[key] !== undefined) fields[key] = String(b[key] || '').trim().slice(0, 60) || null;
        }
        // Directory card: the @handle lists them on the creators page; the topic is its tag.
        if (b.handle !== undefined) fields.handle = String(b.handle || '').trim().replace(/^@/, '').slice(0, 60) || null;
        if (b.topic !== undefined) fields.topic = String(b.topic || '').trim().slice(0, 40) || null;
        // A new photo is resolved here, once, so the page never sits blank
        // waiting for the first background refresh. Saving is a deliberate
        // act, so a second spent here costs nobody a page load.
        if (fields.avatar_url !== undefined) {
          const found = isChannelUrl(fields.avatar_url)
            ? await readChannelAvatar(fields.avatar_url)
            : fields.avatar_url;
          if (found) {
            fields.avatar_cached = found;
            fields.avatar_checked_at = new Date().toISOString();
          } else {
            // No picture from it right now (the site may be down). The
            // picture shown must come from this address: the same address
            // saved again keeps it, a new or cleared one drops it. Either
            // way it is left unchecked so the next page view tries again,
            // with the Instagram fallback.
            const before = await db.creatorBySlug(slug);
            if (!fields.avatar_url || fields.avatar_url !== (before && before.avatar_url)) fields.avatar_cached = null;
            fields.avatar_checked_at = null;
          }
        }
        if (!Object.keys(fields).length) return json({ error: 'nothing to update' }, 400);
        await db.updateCreatorLinks(slug, fields);
        return json({ ok: true, slug, ...fields });
      }

      // ---- CRM: move a lead along and set the next follow-up ---------------
      if (p.startsWith('/api/leads/') && (req.method === 'PATCH' || req.method === 'POST')) {
        const id = recordId(p.split('/')[3]);
        const me = await whoami(req, url, env, db);
        if (!me.role || me.role === 'pending') return json({ error: 'unauthorized' }, 401);
        if (!id) return json({ error: 'not found' }, 404);
        const lead = await db.leadById(id);
        if (!lead) return json({ error: 'not found' }, 404);
        // A creator may only touch leads that came through their own link.
        if (me.role !== 'admin' && lead.creator_slug !== me.creator_slug) {
          return json({ error: 'That lead is not yours.' }, 403);
        }
        const b = await req.json().catch(() => ({}));
        const fields = {};
        if (b.status !== undefined) {
          if (!VALID_LEAD_STATUS.has(String(b.status))) {
            return json({ error: 'unknown status' }, 400);
          }
          fields.status = String(b.status);
          // Moving a lead past "new" is a contact; stamp when it happened.
          if (fields.status !== 'new') fields.last_contacted_at = new Date().toISOString();
        }
        if (b.notes !== undefined) fields.notes = String(b.notes).slice(0, 4000);
        if (b.next_follow_up !== undefined) {
          const d = String(b.next_follow_up || '').trim();
          if (d && !isRealDate(d)) {
            return json({ error: 'Use a date like 2026-09-01.' }, 400);
          }
          fields.next_follow_up = d || null;
        }
        if (!Object.keys(fields).length) return json({ error: 'nothing to update' }, 400);
        await db.updateLead(id, fields);
        return json({ ok: true, id, ...fields });
      }

      if (p === '/api/admin/login' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const email = String(b.email || '').trim().toLowerCase();
        const password = String(b.password || '');
        // Accounts created on the site come first; ADMIN_LOGINS still works.
        const account = await db.adminByEmail(email).catch(() => null);
        const configured = adminLogins(env).get(email);
        if (!account && !configured) {
          return json({
            error: 'No account exists for that email yet — use Sign up to create one.',
            no_account: true,
          }, 401);
        }
        const ok = account
          ? await passwordMatches(password, account.pass_hash)
          : sameString(password, configured);
        if (!ok) return json({ error: 'That password is incorrect.' }, 401);
        const token = await signSession(
          env,
          { email, exp: Date.now() + SESSION_HOURS * 3600 * 1000 },
          await accountSecretFor(env, email)
        );
        return json({ token, email, role: account ? (account.role || 'admin') : 'admin' });
      }

      if (p === '/api/auth/config' && req.method === 'GET') {
        // AUTH_PROVIDERS lists the social logins actually enabled in Supabase,
        // so a page never shows a button that would fail. Defaults to Google.
        const providers = String(env.AUTH_PROVIDERS ?? 'google')
          .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        return json({
          magic_link: Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY),
          password_login: adminLogins(env).size > 0,
          providers,
          url: env.SUPABASE_URL || null,
          anon_key: env.SUPABASE_ANON_KEY || null,
        });
      }

      // A creator's own leads, gated by their access key.
      if (p === '/api/creator/leads' && req.method === 'GET') {
        const me = await whoami(req, url, env, db);
        if (!me.role) return json({ error: 'unauthorized' }, 401);
        if (me.role === 'pending') {
          return json({ error: 'Your application is still being reviewed.', role: 'pending' }, 403);
        }
        // An admin without a creator link of their own has no personal leads.
        if (!me.creator_slug) {
          return json({ error: 'This account is not linked to a creator.', role: me.role }, 403);
        }
        const creator = await db.creatorBySlug(me.creator_slug);
        if (!creator) return json({ error: 'creator not found' }, 404);
        const [leads, counts] = await Promise.all([
          db.leadsForCreator(me.creator_slug),
          db.countsForCreator(me.creator_slug),
        ]);
        const account = me.email ? await db.adminByEmail(me.email).catch(() => null) : null;
        const { key_hash, ...creatorPublic } = creator;
        avatarFor(creatorPublic, db, after);
        return json({
          creator: creatorPublic, leads, counts, role: me.role,
          link: `/${me.creator_slug}`, defaults: await defaultLinks(db),
          email_configured: Boolean(followUpHandoff(env) || (env.RESEND_API_KEY && env.EMAIL_FROM)),
          email_provider: followUpHandoff(env) || (env.RESEND_API_KEY && env.EMAIL_FROM ? 'resend' : null),
          email_verified: account ? Boolean(account.email_verified_at) : null,
        });
      }

      // A YouTube video's real shape (wide or vertical), so each creator's
      // video is framed to fit it. YouTube's own oEmbed answer, cached a week.
      if (p === '/api/video-shape' && req.method === 'GET') {
        let target;
        try { target = new URL(url.searchParams.get('url') || ''); } catch { return json({ error: 'not a web address' }, 400); }
        const host = target.hostname.toLowerCase().replace(/^(www|m)\./, '');
        if (target.protocol !== 'https:' || !['youtube.com', 'youtu.be'].includes(host)) {
          return json({ error: 'only YouTube links' }, 400);
        }
        const cache = typeof caches !== 'undefined' ? caches.default : null;
        const key = new Request(`${url.origin}/api/video-shape?url=${encodeURIComponent(target.toString())}`);
        const hit = cache && await cache.match(key).catch(() => null);
        if (hit) return hit;
        // Only lookups that reach YouTube count; cached answers are free, so a
        // church or school sharing one address isn't cut off.
        if (rateLimited(`shape:${clientIp(req)}`, 120, 60_000)) return json({ error: 'Too many requests.' }, 429);
        let width = null, height = null;
        try {
          const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(target.toString())}`);
          if (r.ok) {
            const o = await r.json();
            if (Number(o.width) > 0 && Number(o.height) > 0) { width = Number(o.width); height = Number(o.height); }
          }
        } catch { /* unknown shape: the page keeps its default frame */ }
        const res = json({ width, height });
        if (width) {
          res.headers.set('cache-control', 'public, max-age=604800');
          if (cache) after(cache.put(key, res.clone()).catch(() => {}));
        }
        return res;
      }

      // The network's defaults on their own, for a page whose creator slug
      // doesn't resolve.
      if (p === '/api/defaults' && req.method === 'GET') {
        return json({ defaults: await defaultLinks(db) });
      }

      if (p.startsWith('/api/creators/') && req.method === 'GET') {
        const asked = p.split('/')[3];
        const row = await creatorForName(db, asked);
        if (!row || row.status === 'suspended') return json({ error: 'creator not found' }, 404);
        // Never the key hash or private contact details on the public config.
        const { key_hash, email, phone, socials, follow_up_greeting, follow_up_message, follow_up_cta_label, follow_up_cta_url, ...pub } = row;
        // The address their photo comes from (a public profile page), before
        // it's swapped for the picture itself.
        pub.photo_source = row.avatar_url || null;
        avatarFor(pub, db, after);
        const { avatar_cached, avatar_checked_at, ...shown } = pub;
        return json({ ...shown, defaults: await defaultLinks(db) });
      }

      if (p === '/api/leads' && req.method === 'POST') {
        if (rateLimited(`lead:${clientIp(req)}`, 20, 10 * 60_000)) {
          return json({ error: 'Too many submissions. Please try again in a few minutes.' }, 429);
        }
        const b = await req.json().catch(() => ({}));
        // Honeypot and timing: bots fill hidden fields and submit instantly.
        if (b.website) return json({ ok: true }, 201);
        if (b.t0 && Date.now() - Number(b.t0) < 1500) return json({ error: 'Please take a moment and try again.' }, 400);
        const step = String(b.step || '');
        const name = String(b.name || '').trim().slice(0, 100);
        const email = String(b.email || '').trim().slice(0, 200);
        if (!VALID_STEPS.has(step)) return json({ error: 'invalid step' }, 400);
        if (!name || !/.+@.+\..+/.test(email)) return json({ error: 'name and a valid email are required' }, 400);
        // Know God asks whether this is a first commitment or a recommitment.
        // Only Know God asks it, and only a plain text answer counts.
        const decision = step === 'know_god' && typeof b.decision === 'string' ? b.decision.trim().slice(0, 40) || null : null;
        if (step === 'know_god' && !KNOW_GOD_DECISIONS.has(decision)) {
          return json({ error: 'Choose first-time commitment or recommitment.' }, 400);
        }
        const interested = b.interested_in_group ? 1 : 0;
        // A link to a creator who doesn't exist (a typo, or one removed) still
        // keeps the person's answer: it goes to the network instead.
        let creatorSlug = String(b.creator_slug || 'default').slice(0, 40);
        if (creatorSlug !== 'default' && !(await db.creatorBySlug(creatorSlug).catch(() => null))) {
          creatorSlug = 'default';
        }
        const path = VALID_PATHS.has(b.path) ? b.path : null;
        const country = String(b.country || '').slice(0, 8) || null;
        const language = String(b.language || '').slice(0, 8) || null;
        if (!b.consent) return json({ error: 'consent is required' }, 400);

        const leadId = await db.insertLead({
          step, name, email,
          phone: String(b.phone || '').slice(0, 40) || null,
          city: String(b.city || '').slice(0, 100) || null,
          message: String(b.message || '').slice(0, 2000) || null,
          decision,
          interested_in_group: interested, group_slot: null, slot_note: null,
          path, country, language, creator_slug: creatorSlug,
        });
        if (interested) {
          await db.insertGroupSignup({ lead_id: leadId, creator_slug: creatorSlug, slot: null });
        }
        // The platform record: one contact per person, one response per
        // submission, then the network's follow-up in the creator's name.
        let recorded = null;
        let emailed = false;
        try {
          const pf = platform(env.DB);
          recorded = await pf.recordSubmission({
            lead_id: leadId, step, name, email, phone: b.phone, city: b.city, country, language,
            creator_slug: creatorSlug, campaign: String(b.utm_campaign || '').slice(0, 120) || null,
            session_id: String(b.session_id || '').slice(0, 64) || null,
            source: String(b.utm_source || b.platform || '').slice(0, 80) || null,
          });
          // What they were shown, where, and from which address: the evidence
          // that has to exist before anyone is contacted, and which cannot be
          // reconstructed later if it was never captured.
          const evidence = {
            contact_id: recorded.contact_id, email, phone: b.phone,
            version: String(b.consent_version || '').slice(0, 40) || undefined,
            source_url: String(b.page_url || '').slice(0, 500),
            creator_slug: creatorSlug, ip: clientIp(req),
            user_agent: req.headers.get('user-agent') || '',
          };
          await pf.logConsent({ ...evidence, channel: 'email', action: 'granted',
            text_shown: String(b.consent_text || '').slice(0, 2000) }).catch(() => {});
          // Texting needs its own written permission, ticked on purpose.
          if (b.sms_consent) {
            await pf.setSmsConsent(recorded.contact_id).catch(() => {});
            await pf.logConsent({ ...evidence, channel: 'sms', action: 'granted',
              text_shown: String(b.sms_consent_text || '').slice(0, 2000) }).catch(() => {});
          }
          // Identify, clean, deduplicate, score: runs after the reply goes out.
          after(enrichContact(pf, recorded.contact_id, { env, fetchFn: fetch }).catch((e) => console.error('enrich failed', e.message)));
          const creator = creatorSlug !== 'default' ? await db.creatorBySlug(creatorSlug).catch(() => null) : null;
          const followUp = async () => sendFollowUp(env, url, db, pf, {
            contact_id: recorded.contact_id, response_id: recorded.response_id, creator, step, name, email,
            defaults: await defaultLinks(db), settings: await db.settings().catch(() => ({})),
          });
          // A GoHighLevel or MailerLite handoff sends nothing from here, so the visitor never waits on it.
          if (followUpHandoff(env)) after(followUp().catch((e) => console.error('follow-up handoff failed', e.message)));
          else emailed = 'sent' === await followUp();
        } catch (err) {
          console.error('platform record failed', err.message);
        }
        return json({ ok: true, response_id: recorded?.response_id || null, emailed }, 201);
      }

      if (p === '/api/admin/leads' && req.method === 'GET') {
        const who = await isAdmin(req, url, env, db);
        if (!who.ok) {
          return who.denied
            ? json({ error: 'That account does not have database access.' }, 403)
            : json({ error: 'unauthorized' }, 401);
        }
        const all = await db.everything();
        return json({
          ...all,
          backend: db.backend,
          admin_email: who.email,
          defaults: await defaultLinks(db),
          applications: await db.applications().catch(() => []),
          accounts: await db.listAdmins().catch(() => []),
          // Enrichment output per contact, keyed by email on the admin page.
          scores: await platform(env.DB).scoreIndex().catch(() => []),
        });
      }

      // Creator share links: /c/<slug> loads the funnel tagged to that creator.
      if (p.startsWith('/c/')) {
        const slug = p.split('/')[2] || 'default';
        return Response.redirect(new URL(`/journey.html?creator=${encodeURIComponent(slug)}`, url).toString(), 302);
      }

      // Vanity creator URLs: jesuspeoplenetwork.com/craigbrown serves the
      // journey page for that creator without changing the address bar, so
      // deep links like /craigbrown#grow keep working. Only a single lowercase
      // segment that isn't a known page or asset qualifies.
      const vanity = p.match(/^\/([a-z0-9][a-z0-9._-]{2,39})\/?$/);
      if (vanity && req.method === 'GET' && !RESERVED_PATHS.has(vanity[1]) && !vanity[1].includes('.')) {
        // Short aliases (/craig for /craigbrown) live in settings; every
        // response is still attributed to the real creator.
        // A database failure answers 503 (via serverError), not "no such creator".
        const owner = await creatorForName(db, vanity[1]);
        if (!owner || owner.status === 'suspended') {
          // Unknown or disabled creator: a real page, not the default funnel.
          const res404 = await env.ASSETS.fetch(new Request(new URL('/unavailable', url), req));
          return new Response(res404.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        // The asset layer answers /journey.html with a redirect; ask for the clean path.
        const journeyReq = new Request(new URL('/journey', url), req);
        const res = await env.ASSETS.fetch(journeyReq);
        if (res.ok) {
          const html = (await res.text()).replace(
            '<head>',
            `<head><script>window.CREATOR_SLUG=${JSON.stringify(owner.slug)};</script>`,
          );
          return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
        }
      }

      // Anything else falls through to static assets.
      return env.ASSETS.fetch(req);
    } catch (err) {
      return serverError(err);
    }
  }
}
