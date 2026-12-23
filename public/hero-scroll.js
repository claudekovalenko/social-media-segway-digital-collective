// The hero phone steps through five scenes: the creator's bio, their
// link-in-bio page, the journey page, the gospel step, and the creator's
// responses with a new one arriving.
//
// Scrolling drives it, the way the NPL SoCal home page pins its globe: the
// stage is taller than the screen, the phone stays pinned while you scroll
// through it, and each stretch of scroll is one scene (scrolling back up runs
// it backwards). While pinned the screens follow the scroll itself, like
// Reels: each screen holds for a stretch, then slides up as you scroll and
// stops where you stop. The pinned block is only as tall as the phone and its
// caption, centred in the screen, so there is no empty band before or after
// it. The pin is only used when they fit on the screen; otherwise, and with
// reduced motion, it doesn't pin:
//   - not enough room: it plays on its own while it is on screen;
//   - reduced motion: it shows the journey page and stays still.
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
  var REST = 3; // the journey page, for reduced motion (and without JS)
  var scene = -1, pinned = false, navH = 0, pinOff = 0, timer = null, onScreen = false, paused = false;

  // Which screen each scene shows: bio, links, journey page (twice: closed,
  // then the video open), responses.
  var screens = stage.querySelectorAll('.hs');
  var SCREEN = [0, 1, 2, 2, 3];
  function clamp(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  // The screen height with a phone's toolbars showing (100svh), so a phone
  // that loads with them hidden still sizes the pinned block to fit when they
  // come back. Elsewhere it is just the window height.
  var probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:100vh;height:100svh;visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  function smallViewport() { return Math.min(window.innerHeight, probe.getBoundingClientRect().height || window.innerHeight); }

  function show(n) {
    n = Math.max(0, Math.min(N - 1, n));
    if (n === scene) return;
    // Playing on its own: only the screen leaving and the one arriving
    // animate; any in between (a jump, or the loop back to the start) moves
    // out of sight instantly. (Pinned, scrub() places the screens.)
    if (!pinned) {
      var from = SCREEN[scene], to = SCREEN[n];
      for (var k = 0; k < screens.length; k++) {
        screens[k].style.transition = (k === from || k === to) ? '' : 'none';
      }
    }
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
  function run() { return stage.getBoundingClientRect().height - pin.getBoundingClientRect().height; }
  // Where the pinned block sticks, as the CSS has it right now.
  // Read once per layout or resize, not on every scroll frame.
  var stickCache = null;
  function stickTop() {
    if (stickCache === null) { var t = parseFloat(getComputedStyle(pin).top); stickCache = isNaN(t) ? pinOff : t; }
    return stickCache;
  }
  function progress() {
    var r = run();
    return r > 0 ? clamp((stickTop() - stage.getBoundingClientRect().top) / r) : 0;
  }
  // Pinned: the scroll position is a place along the scenes, 0 (bio) to 4
  // (responses). Around each scene it holds still; between two it slides,
  // eased, so the screen moves with the finger and stops where it stops.
  var HOLD = 0.15; // the share of each gap spent holding, at each end
  var PAD = 0.35;  // extra hold on the first and last screens, in gaps
  function ease(x) { return x * x * (3 - 2 * x); }
  function stops() { return N - 1 + 2 * PAD; }
  function place() {
    var t = Math.max(0, Math.min(N - 1, progress() * stops() - PAD));
    var i = Math.min(N - 2, Math.floor(t)), f = t - i;
    return i + ease(clamp((f - HOLD) / (1 - 2 * HOLD)));
  }
  // The scroll position at which scene i sits still (the middle of its hold).
  function holdAt(i) {
    return window.scrollY + stage.getBoundingClientRect().top - stickTop() + run() * (i + PAD) / stops();
  }
  var hint = stage.querySelector('.hs-hint');
  // The scenes each screen is on screen for: bio, links, journey page (closed
  // and open), responses.
  var SPAN = [[0, 0], [1, 1], [2, 3], [4, 4]];
  // The phone eases toward where the scroll says it should be, a little
  // each frame, so uneven scroll events (a phone's touch scrolling, a mouse
  // wheel's steps) still give a smooth slide.
  var shown = null, looping = false, lastFrame = 0;
  function scrub(jump) {
    var want = place();
    if (jump || shown === null) shown = want;
    else {
      // The same glide speed at any frame rate (0.28 of the way per 60Hz frame).
      var now = performance.now(), dt = lastFrame ? Math.min(100, now - lastFrame) : 16.7;
      shown += (want - shown) * (1 - Math.pow(0.72, dt / 16.7));
      if (Math.abs(want - shown) < 0.002) shown = want;
    }
    lastFrame = shown === want ? 0 : performance.now();
    render(shown);
    if (shown !== want) tick();
  }
  // One easing step per frame, however many scroll events arrive.
  function tick() {
    if (looping) return;
    looping = true;
    requestAnimationFrame(function () { looping = false; if (pinned) scrub(); });
  }
  function render(pos) {
    for (var k = 0; k < screens.length; k++) {
      var a = SPAN[k][0], b = SPAN[k][1];
      var off = pos < a ? Math.min(1, a - pos) : pos > b ? -Math.min(1, pos - b) : 0;
      screens[k].style.transition = 'none';
      screens[k].style.transform = 'translateY(' + (off * 100).toFixed(2) + '%)';
    }
    // The Scroll pill fades as soon as the bio starts to move.
    if (hint) hint.style.opacity = String(clamp(1 - pos * 4));
    show(Math.round(pos));
  }
  // Like Reels, a scroll that stops between two screens finishes the move to
  // the next screen in the direction it was going (never back against it, so
  // small wheel notches or arrow presses always make progress). Never while a
  // finger is still on the screen.
  var idle = null, touching = false, lastY = window.scrollY, dir = 1;
  function settleSoon() {
    clearTimeout(idle);
    idle = setTimeout(function () {
      if (!pinned || touching) return;
      var p = progress();
      if (p <= 0 || p >= 1) return;
      var pos = place(), near = dir > 0 ? Math.ceil(pos - 0.02) : Math.floor(pos + 0.02);
      if (Math.abs(pos - near) < 0.02) return;
      window.scrollTo({ top: holdAt(near), behavior: 'smooth' });
    }, 160);
  }
  window.addEventListener('touchstart', function () { touching = true; clearTimeout(idle); }, { passive: true });
  window.addEventListener('touchend', function (e) { touching = e.touches.length > 0; if (!touching) settleSoon(); }, { passive: true });
  window.addEventListener('touchcancel', function (e) { touching = e.touches.length > 0; }, { passive: true });
  function unscrub() {
    for (var k = 0; k < screens.length; k++) { screens[k].style.transform = ''; screens[k].style.transition = 'none'; }
    if (hint) hint.style.opacity = '';
    shown = null;
  }
  function fromScroll(jump) { if (pinned) scrub(jump); }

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
    stickCache = null;
    stage.classList.remove('is-pinned');
    if (hero) hero.classList.remove('v2-hero-pinned');
    var room = smallViewport() - navH;
    // Shorter screens (a laptop, a phone with its toolbars showing) get a
    // slightly smaller phone, so it still fits with its caption and can pin.
    var wrap = pin.querySelector('.v2-phonewrap');
    if (wrap) {
      wrap.style.zoom = '';
      var spare = room - (pin.getBoundingClientRect().height - wrap.getBoundingClientRect().height) - 32;
      var z = Math.min(1, spare / wrap.getBoundingClientRect().height);
      if (z < 1 && z >= 0.68 && !reduce.matches) wrap.style.zoom = String(Math.floor(z * 100) / 100);
    }
    var grid = hero && hero.querySelector('.v2-wrap');
    var twoCol = !!(left && grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length > 1);
    var pinH = pin.getBoundingClientRect().height;
    // Room for at least 16px above and below it, so it never sits tight
    // under the nav.
    var fits = pinH + 32 <= room;
    // The CSS centres the pinned block under the nav (in svh, which a phone
    // toolbar doesn't change); this is the fallback for where it will sit.
    pinOff = navH + Math.max(16, (room - pinH) / 2);
    stage.style.setProperty('--pin-h', pinH + 'px');
    if (hero && left) hero.style.setProperty('--hero-left-h', left.getBoundingClientRect().height + 'px');
    // Pinning needs overflow:clip on the hero (hidden would stop it), so a
    // browser without it plays the scenes on its own instead.
    var clipOK = !window.CSS || !CSS.supports || CSS.supports('overflow', 'clip');
    pinned = !reduce.matches && fits && clipOK;
    if (!pinned && wrap) wrap.style.zoom = '';
    if (!pinned) unscrub();
    stage.classList.toggle('is-pinned', pinned);
    if (hero) {
      hero.classList.toggle('v2-hero-pinned', pinned && twoCol);
    }
    if (reduce.matches) { stop(); show(REST); }
    else if (pinned) { stop(); stickCache = null; fromScroll(true); settleSoon(); }
    else play();
  }

  if (dotsBox) {
    dotsBox.hidden = false;
    Array.prototype.forEach.call(dots, function (d, i) {
      d.addEventListener('click', function () {
        if (pinned) {
          // Scroll to where that scene sits still.
          window.scrollTo({ top: holdAt(i), behavior: reduce.matches ? 'auto' : 'smooth' });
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

  window.addEventListener('scroll', function () {
    var y = window.scrollY;
    if (y !== lastY) { dir = y > lastY ? 1 : -1; lastY = y; }
    if (!pinned) return;
    settleSoon();
    tick();
  }, { passive: true });
  // A phone's toolbar grows and shrinks the window as you scroll; that is no
  // reason to redo the layout (and jump the page). On touch screens only a
  // change in width or a big change in height counts; elsewhere any does.
  var resizeTimer = null, lastW = window.innerWidth, lastH = window.innerHeight;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    stickCache = null; // a phone toolbar changes where the block sticks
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
