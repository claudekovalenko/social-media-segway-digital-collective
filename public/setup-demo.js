// Home page: a small click-through example of getting a link: apply, get
// approved, make the page yours (three slides), share it. The bars at the top
// are those four steps; each slide says which one it belongs to (data-seg).
// Sample content only; nothing here is saved or sent.
// Without this script the first slide shows on its own.
(() => {
  const demo = document.getElementById('setupDemo');
  if (!demo) return;
  const slides = [...demo.querySelectorAll('.v2-setup-slide')];
  const dots = [...demo.querySelectorAll('.v2-setup-dots li')];
  const nav = demo.querySelector('.v2-setup-nav');
  const back = demo.querySelector('.v2-setup-back');
  const next = demo.querySelector('.v2-setup-next');
  const count = demo.querySelector('.v2-setup-count');
  let at = 0;

  const show = (i) => {
    at = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach((s, n) => {
      s.classList.toggle('on', n === at);
      s.classList.toggle('past', n < at);
      s.setAttribute('aria-hidden', String(n !== at));
    });
    const seg = Number(slides[at].dataset.seg || at);
    dots.forEach((d, n) => { d.classList.toggle('on', n === seg); d.classList.toggle('done', n < seg); });
    back.disabled = at === 0;
    next.textContent = at === slides.length - 1 ? 'Start over' : 'Next';
    count.textContent = (at + 1) + ' of ' + slides.length;
  };

  // Back disables itself on the first slide; keep keyboard focus on a live button.
  back.addEventListener('click', () => { show(at - 1); if (back.disabled) next.focus(); });
  next.addEventListener('click', () => show(at === slides.length - 1 ? 0 : at + 1));
  demo.classList.add('v2-setup-js');
  nav.hidden = false;
  show(0);
})();
