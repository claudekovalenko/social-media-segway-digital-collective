// The hero phone steps through five scenes: the creator's bio, their
// link-in-bio page, the journey page, the gospel step, and a response.
//
// Scrolling drives it, the way the NPL SoCal home page pins its globe: the
// stage is taller than the screen, the phone stays pinned while you scroll
// through it, and each stretch of scroll is one scene (scrolling back up runs
// it backwards). The pin is only used when the phone and its caption fit on
// the screen; otherwise, and with reduced motion, it doesn't pin:
//   - not enough room: it plays on its own while it is on screen;
//   - reduced motion: it shows the last scene and stays still.
// The dots under the caption jump to a scene either way.
(function () {
  var stage = document.getElementById('heroStage');
  if (!stage) return;
  var hero = stage.closest('.v2-hero');
  var pin = stage.querySelector('.v2-pin');
  var left = hero && hero.querySelector('.v2-wrap > div:first-child');
  var nav = document.querySelector('.v2-root > nav');
  var caps = stage.querySelectorAll('.hs-cap-text p');
  var dotsBox = stage.querySelector('.hs-dots');
  var dots = dotsBox ? dotsBox.querySelectorAll('button') : [];
  var N = caps.length;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)');
  var scene = -1, pinned = false, navH = 0, timer = null, onScreen = false, paused = false;

  function clamp(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

  function show(n) {
    n = Math.max(0, Math.min(N - 1, n));
    if (n === scene) return;
    scene = n;
    stage.setAttribute('data-scene', String(n));
    for (var i = 0; i < N; i++) {
      caps[i].classList.toggle('on', i === n);
      // Only the caption on show is read out.
      caps[i].setAttribute('aria-hidden', i === n ? 'false' : 'true');
      if (dots[i]) dots[i].setAttribute('aria-current', i === n ? 'step' : 'false');
    }
  }

  // Where the stage is in its scroll run, from 0 (pin starts) to 1 (pin ends).
  function progress() {
    var r = stage.getBoundingClientRect();
    var run = r.height - (window.innerHeight - navH);
    return run > 0 ? clamp((navH - r.top) / run) : 0;
  }
  function fromScroll() {
    if (pinned) show(Math.min(N - 1, Math.floor(progress() * N)));
  }

  // Playing on its own, for when it can't pin.
  function stop() { clearTimeout(timer); timer = null; }
  function play() {
    stop();
    if (pinned || reduce.matches || !onScreen || paused) return;
    timer = setTimeout(function () { show((scene + 1) % N); play(); }, scene === N - 1 ? 3200 : 2400);
  }

  function layout() {
    navH = nav ? nav.getBoundingClientRect().height : 0;
    document.documentElement.style.setProperty('--pin-top', navH + 'px');
    // Measure with the pin off, so the sizes are the content's own.
    stage.classList.remove('is-pinned');
    if (hero) hero.classList.remove('v2-hero-pinned');
    var room = window.innerHeight - navH;
    // Shorter screens (a laptop, a phone with its toolbars showing) get a
    // slightly smaller phone, so it still fits with its caption and can pin.
    var wrap = pin.querySelector('.v2-phonewrap');
    if (wrap) {
      wrap.style.zoom = '';
      var spare = room - (pin.getBoundingClientRect().height - wrap.getBoundingClientRect().height) - 30;
      var z = Math.min(1, spare / wrap.getBoundingClientRect().height);
      if (z < 1 && z >= 0.68 && !reduce.matches) wrap.style.zoom = String(Math.floor(z * 100) / 100);
    }
    var grid = hero && hero.querySelector('.v2-wrap');
    var twoCol = !!(left && grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length > 1);
    var fits = pin.getBoundingClientRect().height + 14 <= room;
    if (hero && left) hero.style.setProperty('--hero-left-h', left.getBoundingClientRect().height + 'px');
    // Pinning needs overflow:clip on the hero (hidden would stop it), so a
    // browser without it plays the scenes on its own instead.
    var clipOK = !window.CSS || !CSS.supports || CSS.supports('overflow', 'clip');
    pinned = !reduce.matches && fits && clipOK;
    if (!pinned && wrap) wrap.style.zoom = '';
    stage.classList.toggle('is-pinned', pinned);
    if (hero) {
      hero.classList.toggle('v2-hero-pinned', pinned && twoCol);
    }
    if (reduce.matches) { stop(); show(N - 1); }
    else if (pinned) { stop(); fromScroll(); }
    else play();
  }

  if (dotsBox) {
    dotsBox.hidden = false;
    Array.prototype.forEach.call(dots, function (d, i) {
      d.addEventListener('click', function () {
        if (pinned) {
          // Scroll to the middle of that scene's stretch.
          var r = stage.getBoundingClientRect();
          var run = r.height - (window.innerHeight - navH);
          var top = window.scrollY + r.top - navH + run * (i + 0.5) / N;
          window.scrollTo({ top: top, behavior: reduce.matches ? 'auto' : 'smooth' });
        } else {
          show(i);
          play();
        }
      });
    });
  }

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      onScreen = entries[0].isIntersecting;
      if (onScreen) play(); else stop();
    }, { threshold: 0.35 }).observe(pin);
  } else { onScreen = true; }
  // While someone is looking closely, the self-playing version waits.
  pin.addEventListener('mouseenter', function () { paused = true; stop(); });
  pin.addEventListener('mouseleave', function () {
    if (pin.contains(document.activeElement)) return; // keyboard focus is still here
    paused = false; play();
  });
  pin.addEventListener('focusin', function () { paused = true; stop(); });
  pin.addEventListener('focusout', function () { paused = false; play(); });

  var queued = false;
  window.addEventListener('scroll', function () {
    if (!pinned || queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; fromScroll(); });
  }, { passive: true });
  // A phone's toolbar grows and shrinks the window as you scroll; that is no
  // reason to redo the layout (and jump the page). On touch screens only a
  // change in width or a big change in height counts; elsewhere any does.
  var resizeTimer = null, lastW = window.innerWidth, lastH = window.innerHeight;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      var touch = matchMedia('(pointer: coarse)').matches;
      if (window.innerWidth === lastW && (window.innerHeight === lastH || (touch && Math.abs(window.innerHeight - lastH) < 160))) return;
      lastW = window.innerWidth; lastH = window.innerHeight;
      layout();
    }, 120);
  });
  if (reduce.addEventListener) reduce.addEventListener('change', layout);

  show(0);
  stage.classList.add('hs-ready');
  layout();
})();
