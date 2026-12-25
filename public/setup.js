// The first-time setup a creator sees once they're approved: one thing per
// screen, full screen, with progress bars across the top like Stories. A
// swipe does exactly what Next or Back does: the next screen slides in from
// the right like tapping into a page (the same move as the home page phone). It asks only for the essentials
// and saves them through the same endpoint as the "Your page" form, sending
// only the fields that changed, so nothing else on their page changes. Each
// time it opens it starts from what is saved now (current()), never from a
// copy taken earlier, so it can't put back an old link. Anything left
// blank keeps the network's default and can be changed later in "Your page".
import { attachVideoPreview } from './crm.js';

const FIELDS = ['handle', 'avatar_url', 'know_god_video_url', 'grow_course_url', 'gather_url'];

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const kid of kids) if (kid) n.append(kid);
  return n;
}

// A choice between the network's default and the creator's own link.
function choice(name, label, ownLabel, placeholder, value) {
  const id = 'su-' + name;
  const mine = !!value;
  const wrap = el('div', { class: 'su-choice' });
  const net = el('label', { class: 'su-opt' }, el('input', { type: 'radio', name: id + '-pick', value: 'net' }), el('span', {}, el('b', { text: label }), el('small', { text: 'Ready now' })));
  const own = el('label', { class: 'su-opt' }, el('input', { type: 'radio', name: id + '-pick', value: 'own' }), el('span', {}, el('b', { text: ownLabel }), el('small', { text: 'Paste a link' })));
  const input = el('input', { type: 'url', name, id, placeholder, 'aria-label': ownLabel, inputmode: 'url', autocomplete: 'off' });
  input.value = value || '';
  const field = el('div', { class: 'su-own' }, input);
  wrap.append(net, own, field);
  const set = (isOwn) => {
    net.querySelector('input').checked = !isOwn;
    own.querySelector('input').checked = isOwn;
    field.hidden = !isOwn;
    net.classList.toggle('on', !isOwn);
    own.classList.toggle('on', isOwn);
  };
  net.querySelector('input').addEventListener('change', () => set(false));
  own.querySelector('input').addEventListener('change', () => { set(true); input.focus(); });
  set(mine);
  const fill = (v) => { input.value = v || ''; set(!!v); input.dispatchEvent(new Event('change')); };
  return { node: wrap, value: () => (own.querySelector('input').checked ? input.value.trim() : ''), input, fill };
}

export function mountSetup({ creator, current, pageUrl, save, onDone }) {
  const first = String(creator.name || '').trim().split(/\s+/)[0] || 'there';

  const handle = el('input', { type: 'text', name: 'handle', maxlength: '60', placeholder: '@yourhandle', 'aria-label': 'Your handle', autocomplete: 'off' });
  const photo = el('input', { type: 'url', name: 'avatar_url', placeholder: 'https://www.youtube.com/@yourhandle', 'aria-label': 'Your photo link', inputmode: 'url', autocomplete: 'off' });
  const video = choice('know_god_video_url', 'Use the network\u2019s video', 'Use my own video', 'https://youtu.be/\u2026', '');
  const course = choice('grow_course_url', 'The network\u2019s first course', 'My own course link', 'https://\u2026', '');
  const church = choice('gather_url', 'A church finder', 'My church\u2019s site', 'https://yourchurch.org', '');
  attachVideoPreview(video.input);

  const short = String(pageUrl).replace(/^https?:\/\//, '');
  const copy = el('button', { type: 'button', class: 'su-btn su-main', text: 'Copy your link' });
  const done = el('button', { type: 'button', class: 'su-btn', text: 'Go to your dashboard' });

  const screens = [
    { k: 'Welcome', h: ['Welcome, ', first], p: 'Your page is live. A few quick things and it\u2019s yours.', body: [el('div', { class: 'su-link' }, el('b', { text: short }), el('small', { text: 'Your link' }))], next: 'Start' },
    { k: 'About you', h: ['Who ', 'you are'], p: 'Shown on your page and the creators list.', body: [el('label', { class: 'su-field' }, el('small', { text: 'Your handle' }), handle), el('label', { class: 'su-field' }, el('small', { text: 'Your photo: an image link, or your YouTube channel' }), photo)] },
    { k: 'Step 1 \u00b7 Know God', h: ['Your gospel ', 'video'], p: 'What people see first.', body: [video.node] },
    { k: 'Step 2 \u00b7 Grow with God', h: ['What comes ', 'next'], p: 'Where someone goes after a decision.', body: [course.node] },
    { k: 'Step 3 \u00b7 Get Connected', h: ['A local ', 'church'], p: 'The goal of every journey.', body: [church.node] },
    { k: 'Share', h: ['Share ', 'your link'], p: 'Put it in your bio. Every response shows up on your dashboard.', body: [el('div', { class: 'su-link' }, el('b', { text: short }), el('small', { text: 'Your link' })), el('div', { class: 'su-actions' }, copy, done)], next: null },
  ];

  const bars = el('ol', { class: 'su-bars', 'aria-hidden': 'true' });
  const feed = el('div', { class: 'su-feed' });
  const close = el('button', { type: 'button', class: 'su-close', 'aria-label': 'Skip setup for now', text: 'Skip' });
  const root = el('div', { class: 'su', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Set up your page', tabindex: '-1' }, bars, close, feed);
  root.hidden = true;

  const nodes = screens.map((s, i) => {
    bars.append(el('li', {}, el('i')));
    const h = el('h2', {}, s.h[0], el('em', { text: s.h[1] }));
    const sec = el('section', { class: 'su-screen', tabindex: '-1', 'aria-label': (i + 1) + ' of ' + screens.length + ': ' + s.k },
      el('div', { class: 'su-card' },
        el('p', { class: 'su-k', text: s.k }), h, el('p', { class: 'su-p', text: s.p }), ...s.body,
        el('p', { class: 'su-status', role: 'status' }),
        s.next === null ? null : el('div', { class: 'su-nav' },
          i > 0 ? el('button', { type: 'button', class: 'su-btn su-back', text: 'Back' }) : null,
          el('button', { type: 'button', class: 'su-btn su-main su-next', text: s.next || 'Next' }))));
    feed.append(sec);
    return sec;
  });

  let at = 0;
  // Shows screen i: earlier screens wait off to the left, later ones to the
  // right, and only the one in view can be reached by keyboard.
  const show = (i, focus) => {
    const from = at;
    at = i;
    nodes.forEach((n, k) => {
      // Only the screen leaving and the one arriving move; the rest jump.
      n.style.transition = k === i || k === from ? '' : 'none';
      n.classList.toggle('on', k === i);
      n.classList.toggle('past', k < i);
      n.inert = k !== i;
      n.setAttribute('aria-hidden', k === i ? 'false' : 'true');
    });
    bars.querySelectorAll('li').forEach((li, n) => { li.classList.toggle('on', n === i); li.classList.toggle('done', n < i); });
    nodes[i].scrollTop = 0;
    // Focus the screen itself, so a phone keyboard doesn't pop up on every step.
    if (focus) nodes[i].focus({ preventScroll: true });
  };
  const go = (i) => {
    i = Math.max(0, Math.min(nodes.length - 1, i));
    if (i !== at) show(i, true);
  };
  feed.addEventListener('click', (e) => {
    if (e.target.closest('.su-next')) go(at + 1);
    else if (e.target.closest('.su-back')) go(at - 1);
  });
  // A swipe is the same as pressing Next or Back. Left or up goes on, right
  // or down goes back; up and down only where the screen has nothing to
  // scroll (a landscape phone scrolls the screen instead).
  let sx = null, sy = 0, st = 0;
  feed.addEventListener('touchstart', (e) => {
    // A drag inside a field scrolls or selects its text; it isn't a swipe.
    if (e.touches.length !== 1 || e.target.closest('input')) { sx = null; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now();
  }, { passive: true });
  feed.addEventListener('touchend', (e) => {
    if (sx === null) return;
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    sx = null;
    if (Date.now() - st > 800) return;
    const scrolls = nodes[at].scrollHeight > nodes[at].clientHeight + 2;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) go(at + (dx < 0 ? 1 : -1));
    else if (!scrolls && Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.2) go(at + (dy < 0 ? 1 : -1));
  }, { passive: true });
  // A mouse wheel or trackpad flick: one screen per gesture.
  let wheelUntil = 0;
  feed.addEventListener('wheel', (e) => {
    // Ctrl+wheel (and trackpad pinch) is zooming, not a swipe.
    if (e.ctrlKey || nodes[at].scrollHeight > nodes[at].clientHeight + 2) return;
    e.preventDefault();
    const now = Date.now(), d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const wasIdle = now > wheelUntil;
    wheelUntil = now + 450;
    if (wasIdle && Math.abs(d) > 8) go(at + (d > 0 ? 1 : -1));
  }, { passive: false });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      // Keep focus inside the setup while it is open.
      const items = [...root.querySelectorAll('button, input, a[href]')].filter((n) => !n.closest('[hidden], [inert]') && n.offsetParent !== null);
      if (!items.length) return;
      const f = items[0], l = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === f || document.activeElement === root)) { e.preventDefault(); l.focus(); }
      else if (!e.shiftKey && document.activeElement === l) { e.preventDefault(); f.focus(); }
    } else if (e.key === 'Escape') { e.preventDefault(); finish(); }
    else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'radio') { e.preventDefault(); go(at + 1); }
    else if ((e.key === 'PageDown' || e.key === 'PageUp') && e.target.tagName !== 'INPUT') { e.preventDefault(); go(at + (e.key === 'PageDown' ? 1 : -1)); }
  });

  // A message on the screen it is about (each screen has its own line).
  const say = (i, msg) => {
    nodes.forEach((n, k) => { n.querySelector('.su-status').textContent = k === i ? msg : ''; });
  };
  const values = () => ({
    handle: handle.value.trim().replace(/^@/, ''),
    avatar_url: photo.value.trim(),
    know_god_video_url: video.value(),
    grow_course_url: course.value(),
    gather_url: church.value(),
  });
  let start = {};
  function fillFromSaved() {
    const c = current();
    handle.value = c.handle ? '@' + String(c.handle).replace(/^@/, '') : '';
    photo.value = c.avatar_url || '';
    video.fill(c.know_god_video_url);
    course.fill(c.grow_course_url);
    church.fill(c.gather_url);
    start = values();
    say(-1, '');
  }
  const okLink = (s) => /^https?:\/\/[^\s]+\.[^\s]+/i.test(s);
  let saving = null;
  // Saves the fields that changed; resolves to them ({} when nothing did),
  // or null when it couldn't save.
  async function persist() {
    const v = values(), changed = {};
    for (const k of FIELDS) if (v[k] !== start[k]) changed[k] = v[k];
    if (!Object.keys(changed).length) return changed;
    for (const inp of [photo, video.input, course.input, church.input]) {
      const val = inp.value.trim();
      if (!inp.closest('[hidden]') && val && !okLink(val)) {
        const i = nodes.indexOf(inp.closest('.su-screen'));
        go(i);
        say(i, 'That link doesn\u2019t look right. It should start with https://. Or choose the network\u2019s option.');
        inp.focus();
        return null;
      }
    }
    saving = saving || save(changed).finally(() => { saving = null; });
    try { await saving; start = v; return changed; }
    catch (err) {
      say(at, err.message || 'Could not save. Try again.');
      // Focus the screen showing the message, not a field scrolled away.
      const btn = nodes[at].querySelector('.su-next, .su-actions .su-btn');
      if (btn) btn.focus();
      return null;
    }
  }
  async function finish() {
    const changed = await persist();
    if (changed === null) return;
    root.hidden = true;
    document.documentElement.classList.remove('su-open');
    if (onDone) onDone(changed);
  }
  done.addEventListener('click', finish);
  close.addEventListener('click', finish);
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(pageUrl); copy.textContent = 'Copied'; }
    catch { say(nodes.length - 1, pageUrl); }
  });

  document.body.append(root);
  return {
    open() {
      fillFromSaved();
      root.hidden = false;
      document.documentElement.classList.add('su-open');
      show(0, false);
      root.focus();
    },
    FIELDS,
  };
}
