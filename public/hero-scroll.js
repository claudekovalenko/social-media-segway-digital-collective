// The hero phone steps through five scenes: the creator's bio, their
// link-in-bio page, the journey page, the gospel step, and the creator's
// responses with a new one arriving.
//
// Scrolling drives it, the way the NPL SoCal home page pins its globe: the
// stage is taller than the screen, the phone stays pinned while you scroll
// through it, and each stretch of scroll is one scene (scrolling back up runs
// it backwards). The pinned block is only as tall as the phone and its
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

  // What gets tapped on each scene to reach the next one: the link in the
  // bio, the journey link, the Know God step, and the commitment button.
  var TAP = ['.hb-link', '.hl-jpn', '.v2-step.v2-open', '.v2-commit'];
  var phoneScreen = stage.querySelector('.v2-screen');
  var touch = document.createElement('span');
  touch.className = 'hs-touch';
  touch.setAttribute('aria-hidden', 'true');
  if (phoneScreen) phoneScreen.appendChild(touch);
  var EASE = 'cubic-bezier(.32,.72,0,1)';
  var moving = [], settle = function () {};
  function tapTarget(sc) {
    var scr = screens[SCREEN[sc]];
    return scr && TAP[sc] ? scr.querySelector(TAP[sc]) : null;
  }
  // The tapped thing's box inside its screen, in percent, so the phone's
  // zoom on short screens doesn't matter.
  function boxOf(el) {
    var s = el.closest('.hs').getBoundingClientRect(), r = el.getBoundingClientRect();
    var pc = function (v, of) { return Math.max(0, v / of * 100).toFixed(2) + '%'; };
    return {
      clip: 'inset(' + pc(r.top - s.top, s.height) + ' ' + pc(s.right - r.right, s.width) + ' ' + pc(s.bottom - r.bottom, s.height) + ' ' + pc(r.left - s.left, s.width) + ' round 12px)',
      x: ((r.left + r.width / 2 - s.left) / s.width * 100) + '%',
      y: ((r.top + r.height / 2 - s.top) / s.height * 100) + '%'
    };
  }
  // One step forward: the fingertip taps and the thing presses in, and at the
  // same moment the next screen starts opening out of it. One step back: the
  // screen folds back into the thing that opened it. Jumps just fade.
  function move(fromScene, toScene) {
    settle();
    if (reduce.matches || !phoneScreen || !phoneScreen.animate || fromScene < 0) return;
    var a = SCREEN[fromScene], b = SCREEN[toScene];
    var forward = toScene === fromScene + 1, back = toScene === fromScene - 1;
    var anims = [], leaving = null, top = null;
    try {
      var t = forward ? tapTarget(fromScene) : back ? tapTarget(toScene) : null;
      if (forward && t) {
        var bx = boxOf(t);
        touch.style.left = bx.x; touch.style.top = bx.y;
        // Gone by the time the new screen has opened, so it never rests on
        // a different button there.
        anims.push(touch.animate([{ opacity: 0, transform: 'scale(1.6)' }, { opacity: 1, transform: 'scale(.9)', offset: .4 }, { opacity: 0, transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' }));
        anims.push(t.animate([{ transform: 'none' }, { transform: 'scale(.94)', offset: .4 }, { transform: 'none' }], { duration: 300, easing: 'ease-out' }));
      }
      if (a !== b && t && (forward || back)) {
        var box = boxOf(t).clip, full = 'inset(0% 0% 0% 0% round 0px)';
        leaving = screens[a];
        leaving.classList.add('hs-leaving');
        top = forward ? screens[b] : screens[a];
        var under = forward ? screens[a] : screens[b];
        top.style.zIndex = '2';
        var T = { duration: forward ? 520 : 440, easing: EASE, fill: 'both', delay: forward ? 60 : 0 };
        anims.push(top.animate(forward
          ? [{ clipPath: box, transform: 'scale(.98)' }, { clipPath: full, transform: 'none' }]
          : [{ clipPath: full, transform: 'none', opacity: 1 }, { opacity: 1, offset: .7 }, { clipPath: box, transform: 'scale(.98)', opacity: 0 }], T));
        anims.push(under.animate(forward
          ? [{ transform: 'none', opacity: 1 }, { transform: 'scale(.94)', opacity: 0 }]
          : [{ transform: 'scale(.94)', opacity: 0 }, { transform: 'none', opacity: 1 }], T));
      } else if (a !== b) {
        anims.push(screens[b].animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' }));
      }
    } catch (e) { /* a browser that can't run the move just switches */ }
    moving = anims;
    var done = false;
    settle = function () {
      if (done) return;
      done = true;
      if (leaving) leaving.classList.remove('hs-leaving');
      if (top) top.style.zIndex = '';
      moving.forEach(function (x) { x.cancel(); });
      moving = [];
      settle = function () {};
    };
    // Tidy up once every part has finished.
    var left = anims.length;
    if (!left) settle();
    anims.forEach(function (x) {
      var one = function () { if (--left === 0) settle(); };
      if (x.finished) x.finished.then(one, function () {});
      else x.onfinish = one;
    });
  }

  function show(n) {
    n = Math.max(0, Math.min(N - 1, n));
    if (n === scene) return;
    var was = scene;
    scene = n;
    move(was, n);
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
  // While scrolling, move one scene at a time and let each one land before
  // the next, so a hard flick still shows every screen instead of skipping.
  var stepTimer = null, STEP_MS = 460; // most of a move: the next can start as it lands
  function target() { return Math.min(N - 1, Math.floor(progress() * N)); }
  function fromScroll(jump) {
    if (!pinned) return;
    if (jump) { clearTimeout(stepTimer); stepTimer = null; show(target()); return; }
    if (stepTimer) return; // the last step is still landing
    var t = target();
    if (t === scene) return;
    show(scene + (t > scene ? 1 : -1));
    stepTimer = setTimeout(function () { stepTimer = null; fromScroll(); }, STEP_MS);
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
    stage.classList.toggle('is-pinned', pinned);
    if (hero) {
      hero.classList.toggle('v2-hero-pinned', pinned && twoCol);
    }
    if (reduce.matches) { stop(); show(REST); }
    else if (pinned) { stop(); stickCache = null; fromScroll(true); }
    else play();
  }

  if (dotsBox) {
    dotsBox.hidden = false;
    Array.prototype.forEach.call(dots, function (d, i) {
      d.addEventListener('click', function () {
        if (pinned) {
          // Scroll to the middle of that scene's stretch.
          var top = window.scrollY + stage.getBoundingClientRect().top - stickTop() + run() * (i + 0.5) / N;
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
