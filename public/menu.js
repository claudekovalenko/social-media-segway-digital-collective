// Phones: the header has room only for the logo and Sign in, so the page links
// open in a panel that slides in from the side. The panel copies the links
// already in the header, so each page keeps one list. Without this script
// (or above phone width) the header is as before.
(() => {
  const nav = document.querySelector('.v2-root > nav');
  const links = nav && nav.querySelector('.v2-nav-links');
  const items = links ? [...links.querySelectorAll('a:not(.v2-pill)')] : [];
  if (!items.length) return;

  // The panel lives outside the header: the header's blur would otherwise
  // pin a fixed panel to the header instead of the screen.
  const scrim = document.createElement('div');
  scrim.className = 'v2-menu-scrim';

  const panel = document.createElement('div');
  panel.className = 'v2-menu';
  panel.id = 'v2-menu';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'Menu');
  panel.inert = true;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'v2-menu-close';
  close.setAttribute('aria-label', 'Close menu');
  close.innerHTML = '<span aria-hidden="true"></span>';
  panel.append(close);

  const list = document.createElement('nav');
  list.className = 'v2-menu-links';
  list.setAttribute('aria-label', 'Pages');
  for (const a of items) {
    const copy = a.cloneNode(true);
    // "Why" reads better spelled out in a list of its own.
    if (copy.getAttribute('href') === 'why.html') copy.textContent = 'Why we exist';
    list.append(copy);
  }
  panel.append(list);

  const cta = document.createElement('a');
  cta.className = 'v2-pill v2-dark v2-menu-cta';
  cta.href = 'login.html?join=1';
  cta.innerHTML = 'Create your link &rarr;';
  panel.append(cta);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'v2-menu-btn';
  button.setAttribute('aria-controls', 'v2-menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', 'Menu');
  button.innerHTML = '<span aria-hidden="true"></span>';

  const root = document.documentElement;
  const setOpen = (open) => {
    panel.inert = !open;
    panel.classList.toggle('open', open);
    scrim.classList.toggle('open', open);
    root.classList.toggle('v2-menu-locked', open);
    button.setAttribute('aria-expanded', String(open));
    if (open) close.focus({ preventScroll: true });
  };
  const isOpen = () => panel.classList.contains('open');
  // Closing hands focus back to the button that opened the menu.
  const dismiss = () => { setOpen(false); button.focus({ preventScroll: true }); };
  button.addEventListener('click', () => setOpen(true));
  close.addEventListener('click', dismiss);
  scrim.addEventListener('click', dismiss);
  // Following a link (including one to a section of this page) closes the menu.
  panel.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') { dismiss(); return; }
    // While open, Tab cycles inside the menu: the page behind it is covered.
    if (e.key === 'Tab') {
      const stops = [...panel.querySelectorAll('a, button')];
      const first = stops[0], last = stops[stops.length - 1];
      if (!panel.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  // Turning a phone sideways can make the full header fit again; the button
  // is hidden then, so focus is not moved to it.
  matchMedia('(min-width: 641px)').addEventListener('change', (e) => { if (e.matches && isOpen()) setOpen(false); });

  links.append(button);
  document.body.append(scrim, panel);
})();
