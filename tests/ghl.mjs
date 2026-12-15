// GoHighLevel handoff, tested against a stand-in for HighLevel's API.
// Nothing here reaches GoHighLevel: the fake below answers the same paths
// the real API uses, keeps contacts and tags in memory, and records every
// call so the checks (and the printed walk-through) can look at them.
// Run: node tests/ghl.mjs        (add --trace to print every call)
import { sendFollowUp } from '../platform-routes.js';
import { syncToGHL, unsubscribeInGHL, followUpHandoff, GHL_TAGS } from '../platform.js';

let failures = 0;
const check = (ok, name, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`);
};
const TRACE = process.argv.includes('--trace');
const url = new URL('https://site.test/api/leads');
const env = { GHL_API_KEY: 'pit-test-token', GHL_LOCATION_ID: 'loc_test_123' };

// ---- the stand-in GoHighLevel -----------------------------------------------------
function fakeGhl() {
  const contacts = new Map(); // email -> { id, email, firstName, lastName, tags:Set, dndSettings }
  const calls = [];
  let next = 1;
  let failNext = null; // { status, body } to answer the next call with
  const reply = (status, data) => new Response(JSON.stringify(data), { status });
  const fetchFn = async (u, init = {}) => {
    const path = u.replace('https://services.leadconnectorhq.com', '');
    const body = init.body ? JSON.parse(init.body) : null;
    const call = { method: init.method || 'GET', path, body, auth: init.headers?.authorization, version: init.headers?.version, signal: init.signal };
    calls.push(call);
    if (TRACE) console.log(`      → ${call.method} ${path} ${body ? JSON.stringify(body) : ''}`);
    if (failNext) { const f = failNext; failNext = null; return reply(f.status, f.body); }
    if (call.auth !== 'Bearer pit-test-token' || call.version !== '2021-07-28') return reply(401, { message: 'Invalid JWT' });
    if (path === '/contacts/upsert' && call.method === 'POST') {
      if (body.locationId !== 'loc_test_123') return reply(403, { message: 'The token does not have access to this location.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email || '')) return reply(422, { message: ['email must be an email'] });
      const isNew = !contacts.has(body.email);
      const c = contacts.get(body.email) || { id: `ct_${next++}`, email: body.email, tags: new Set(), dndSettings: {} };
      if (body.firstName !== undefined) c.firstName = body.firstName;
      if (body.lastName !== undefined) c.lastName = body.lastName;
      if (body.source) c.source = body.source;
      if (body.dndSettings) c.dndSettings = { ...c.dndSettings, ...body.dndSettings };
      contacts.set(body.email, c);
      return reply(isNew ? 201 : 200, { new: isNew, contact: { id: c.id, email: c.email, tags: [...c.tags], dndSettings: c.dndSettings, dnd: false } });
    }
    const m = path.match(/^\/contacts\/([^/]+)\/tags$/);
    if (m && call.method === 'POST') {
      const c = [...contacts.values()].find((x) => x.id === decodeURIComponent(m[1]));
      if (!c) return reply(404, { message: 'Contact not found' });
      const added = body.tags.filter((t) => !c.tags.has(t));
      body.tags.forEach((t) => c.tags.add(t));
      call.newTags = added; // what a "tag added" workflow trigger would fire on
      return reply(201, { tags: [...c.tags] });
    }
    return reply(404, { message: 'Not found' });
  };
  return { fetchFn, contacts, calls, failWith: (status, body) => { failNext = { status, body }; } };
}

// ---- which service takes follow-ups ---------------------------------------------
check(followUpHandoff({}) === null, 'routing: no service set, the site sends its own email (or none)');
check(followUpHandoff({ MAILERLITE_API_KEY: 'k' }) === 'mailerlite', 'routing: MailerLite alone keeps working as before');
check(followUpHandoff({ GHL_API_KEY: 'k' }) === null, 'routing: a GHL token without a location id does nothing');
check(followUpHandoff({ ...env, MAILERLITE_API_KEY: 'k' }) === 'ghl', 'routing: with both set, only GoHighLevel gets the person');

// ---- a walk-through: three sample people ------------------------------------------
console.log('\nSample run (made-up people, stand-in GoHighLevel):');
const g = fakeGhl();

console.log('  1. Maria Ortiz takes Know God on /craigbrown');
let r = await syncToGHL(env, { email: 'maria.test@example.org', name: 'Maria  Ortiz', type: 'reported_commitment', creator_slug: 'craigbrown' }, g.fetchFn);
const maria = g.contacts.get('maria.test@example.org');
console.log(`     → ${r.status}, contact ${r.provider_id}, tags: ${[...maria.tags].join(', ')}`);
check(r.status === 'synced' && maria.firstName === 'Maria' && maria.lastName === 'Ortiz', 'ghl: a new response becomes a contact with first and last name', JSON.stringify(r));
check(maria.tags.has(GHL_TAGS.reported_commitment) && maria.tags.has('jpn-creator-craigbrown'), 'ghl: the contact is tagged with the step and the creator');
check(maria.source === 'Jesus People Network', 'ghl: the contact says where it came from');
check(g.calls.every((c) => c.auth === 'Bearer pit-test-token' && c.version === '2021-07-28'), 'ghl: every call carries the token and the API version');
check(g.calls.every((c) => c.signal instanceof AbortSignal), 'ghl: every call has a time limit');
const upsertBody = g.calls[0].body;
check(!('phone' in upsertBody) && !('city' in upsertBody) && !('tags' in upsertBody) && !('dndSettings' in upsertBody),
  'ghl: only email, name and source go in the contact; no phone, city, or DND change', JSON.stringify(upsertBody));

console.log('  2. Maria comes back a week later and starts Grow with God');
g.calls.length = 0;
r = await syncToGHL(env, { email: 'maria.test@example.org', name: 'Maria Ortiz', type: 'discipleship_start', creator_slug: 'craigbrown' }, g.fetchFn);
console.log(`     → ${r.status}, same contact ${r.provider_id}, tags: ${[...maria.tags].join(', ')}`);
check(r.status === 'synced' && g.contacts.size === 1, 'ghl: a returning person is updated, not duplicated');
check(maria.tags.has(GHL_TAGS.reported_commitment) && maria.tags.has(GHL_TAGS.discipleship_start), 'ghl: earlier tags are kept; the new step tag is added');
check(g.calls[1].newTags.join() === GHL_TAGS.discipleship_start, 'ghl: only the new step tag is "added", so only the Grow workflow would start', JSON.stringify(g.calls[1].newTags));

console.log('  3. Devon unsubscribes from a site email');
g.calls.length = 0;
await syncToGHL(env, { email: 'devon.test@example.org', name: 'Devon', type: 'reported_commitment', creator_slug: 'default' }, g.fetchFn);
const u = await unsubscribeInGHL(env, 'devon.test@example.org', g.fetchFn);
const devon = g.contacts.get('devon.test@example.org');
console.log(`     → ${u.status}; email DND in GoHighLevel: ${devon.dndSettings.Email?.status}`);
check(u.status === 'unsubscribed' && devon.dndSettings.Email?.status === 'active', 'ghl: unsubscribing here turns on email DND there');
check(devon.tags.has('jpn-creator-default'), 'ghl: a response through the main site is tagged as the collective');
r = await syncToGHL(env, { email: 'devon.test@example.org', name: 'Devon', type: 'church_connection', creator_slug: 'default' }, g.fetchFn);
console.log(`     Devon responds again → ${r.status} (${r.error}); tags unchanged: ${[...devon.tags].join(', ')}`);
check(r.status === 'suppressed' && !devon.tags.has(GHL_TAGS.church_connection), 'ghl: someone with email DND is never tagged again, so no workflow starts');
check(devon.dndSettings.Email.status === 'active', 'ghl: DND is never switched off from here');

// ---- when GoHighLevel misbehaves ---------------------------------------------------
console.log('\nFailures:');
r = await syncToGHL(env, { email: 'not-an-email', name: 'X', type: 'reported_commitment' }, g.fetchFn);
check(r.status === 'failed' && /email/.test(r.error), 'ghl: a refused contact is logged as failed with the reason', JSON.stringify(r));
{
  // A contact is created, then the tags call hits a server error once: tried again, so they still get their step.
  const g3 = fakeGhl();
  let tagTries = 0;
  const flaky = async (u, init) => { if (u.endsWith('/tags') && tagTries++ === 0) return new Response('{"message":"Internal error"}', { status: 500 }); return g3.fetchFn(u, init); };
  const t = await syncToGHL(env, { email: ' Erin.Test@Example.org ', name: 'Erin', type: 'reported_commitment' }, flaky);
  const erin = g3.contacts.get('erin.test@example.org');
  check(t.status === 'synced' && tagTries === 2 && erin && erin.tags.has(GHL_TAGS.reported_commitment), 'ghl: a failed tags call is tried once more, so the step still lands', JSON.stringify(t));
  check(Boolean(erin), 'ghl: the email is sent trimmed and lower-case, so unsubscribes match it');
  const objErr = await syncToGHL(env, { email: 'o.test@example.org', name: 'O', type: 'reported_commitment' }, async () => new Response('{"message":{"field":"email"}}', { status: 400 }));
  check(objErr.status === 'failed' && objErr.error.includes('field'), 'ghl: an error reply in an unusual shape is still readable', JSON.stringify(objErr));
}
check(followUpHandoff({ GHL_API_KEY: ' ', GHL_LOCATION_ID: ' ' }) === null, 'routing: blank GHL settings count as not set');
g.failWith(429, { message: 'Too many requests' });
r = await syncToGHL(env, { email: 'busy.test@example.org', name: 'B', type: 'reported_commitment' }, g.fetchFn);
check(r.status === 'failed' && /Too many/.test(r.error), 'ghl: a rate-limit refusal is logged as failed, not lost', JSON.stringify(r));
r = await syncToGHL({ ...env, GHL_API_KEY: 'wrong' }, { email: 'a.test@example.org', name: 'A', type: 'reported_commitment' }, g.fetchFn);
check(r.status === 'failed' && /JWT/.test(r.error), 'ghl: a wrong or revoked token is logged as failed', JSON.stringify(r));
r = await syncToGHL({ ...env, GHL_LOCATION_ID: 'other' }, { email: 'a.test@example.org', name: 'A', type: 'reported_commitment' }, g.fetchFn);
check(r.status === 'failed' && /location/.test(r.error), 'ghl: a token for another sub-account is logged as failed', JSON.stringify(r));
r = await syncToGHL(env, { email: 'a.test@example.org', name: 'A', type: 'reported_commitment' }, async () => { throw new Error('network down'); });
check(r.status === 'failed' && r.error === 'network down', 'ghl: a network error never throws');
r = await syncToGHL(env, { email: 'a.test@example.org', name: 'A', type: 'reported_commitment' }, async () => new Response('<html>ok</html>', { status: 200 }));
check(r.status === 'failed', 'ghl: an unexpected reply is not logged as synced', JSON.stringify(r));
r = await syncToGHL(env, { email: 'a.test@example.org', name: 'A', type: 'not_a_step' }, g.fetchFn);
check(r.status === 'skipped', 'ghl: an unknown step is skipped, not sent');
check((await unsubscribeInGHL({}, 'a@example.org', g.fetchFn)).status === 'skipped', 'ghl: without a token nothing is sent');

// ---- through the site's own follow-up step (the consent gate) ---------------------
{
  const logged = [];
  const pfBlocked = { mayContact: async () => ({ ok: false, reason: 'unsubscribed' }), logCommunication: async (row) => { logged.push(row); } };
  const res = await sendFollowUp(env, url, null, pfBlocked, { contact_id: 9, response_id: 1, creator: null, step: 'know_god', name: 'Ann', email: 'a@example.org', defaults: {}, settings: {} });
  check(res === 'suppressed' && logged[0].status === 'suppressed', 'site: an unsubscribed contact is never handed to GoHighLevel', JSON.stringify(logged));

  // With consent, sendFollowUp hands the response to GoHighLevel and logs it.
  const g2 = fakeGhl();
  const realFetch = globalThis.fetch;
  globalThis.fetch = g2.fetchFn;
  try {
    const rows = [];
    const pfOk = { mayContact: async () => ({ ok: true }), contactById: async () => ({ id: 5 }), logCommunication: async (row) => { rows.push(row); } };
    const out = await sendFollowUp({ ...env, MAILERLITE_API_KEY: 'also-set' }, url, null, pfOk, { contact_id: 5, response_id: 2, creator: { slug: 'craigbrown' }, step: 'know_god', name: 'Ann Lee', email: 'ann.test@example.org', defaults: {}, settings: {} });
    check(out === 'synced' && rows[0].provider === 'ghl' && rows[0].status === 'synced' && rows[0].creator_slug === 'craigbrown',
      'site: a consented response is handed to GoHighLevel and logged', JSON.stringify(rows));
    check(g2.calls.every((c) => c.path.startsWith('/contacts')), 'site: with both services set, MailerLite is not called');
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall GoHighLevel checks passed');
process.exit(failures ? 1 : 0);
