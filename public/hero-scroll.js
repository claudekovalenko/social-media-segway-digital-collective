// The hero phone steps through five scenes: the creator's bio, their
// link-in-bio page, the journey page, the gospel step, and the creator's
// responses with a new one arriving.
//
// Scrolling drives it, the way the NPL SoCal home page drives its globe: the
// stage is taller than the screen and the phone stays pinned while the page
// scrolls through it, normally, never held or pulled. The phone follows the
// scroll position, easing toward it every frame, so a wheel's steps and a
// phone's flicks become one smooth move, and each move between screens (the
// tapped thing pressing in, the next screen opening out of it) plays exactly
// as far as the scroll has gone, backwards on the way up. Each scene rests a
// while before the next move starts. The pinned block is only as tall as the
// phone and its caption, centred in the screen. The pin is only used when
// they fit on the screen; otherwise, and with reduced motion, it doesn't pin:
//   - not enough room: it plays on its own while it is on screen;
//   - reduced motion: it shows the journey page and stays still.
// The dots under the caption go to a scene either way.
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
    return { clip: 'inset(' + pc(r.top - s.top, s.height) + ' ' + pc(s.right - r.right, s.width) + ' ' + pc(s.bottom - r.bottom, s.height) + ' ' + pc(r.left - s.left, s.width) + ' round 12px)' };
  }
  // One step forward: the thing tapped presses in, and at the same moment
  // the next screen starts opening out of it. One step back: the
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
        anims.push(t.animate([{ transform: 'none' }, { transform: 'scale(.94)', offset: .4 }, { transform: 'none' }], { duration: 260, easing: 'ease-out' }));
      }
      if (a !== b && t && (forward || back)) {
        var box = boxOf(t).clip, full = 'inset(0% 0% 0% 0% round 0px)';
        leaving = screens[a];
        leaving.classList.add('hs-leaving');
        top = forward ? screens[b] : screens[a];
        var under = forward ? screens[a] : screens[b];
        top.style.zIndex = '2';
        var T = { duration: forward ? 420 : 380, easing: EASE, fill: 'both', delay: forward ? 30 : 0 };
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

  // The scene the phone is on: which screen shows (by data-scene), plus the
  // caption and dots for it.
  function setScene(n) {
    setCaption(n);
    if (n === scene) return;
    scene = n;
    stage.setAttribute('data-scene', String(n));
    setCaption(n);
  }
  var capOn = -1;
  function setCaption(n) {
    if (n === capOn) return;
    capOn = n;
    for (var i = 0; i < N; i++) {
      caps[i].classList.toggle('on', i === n);
      // Only the caption on show is read out.
      caps[i].setAttribute('aria-hidden', i === n ? 'false' : 'true');
      if (dots[i]) dots[i].setAttribute('aria-current', i === n ? 'step' : 'false');
    }
  }
  // A jump with its move played out (the self-playing version and the dots).
  function show(n) {
    n = Math.max(0, Math.min(N - 1, n));
    if (n === scene) { setCaption(n); return; }
    var was = scene;
    move(was, n);
    setScene(n);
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

  // ---- Following the scroll ------------------------------------------------
  // The run is split evenly between the scenes. Within each share the scene
  // rests for the first and last DWELL of it, and the move to the next one
  // plays in between, scrubbed: its animations are paused and set to where
  // the scroll is.
  var DWELL = 0.22, LEN = 1000;
  var pair = null; // the move under way: { k, anims, top }
  function dropPair() {
    if (!pair) return;
    pair.anims.forEach(function (x) { x.cancel(); });
    if (pair.top) { pair.top.classList.remove('hs-leaving'); pair.top.style.zIndex = ''; }
    pair = null;
  }
  function buildPair(k) {
    dropPair();
    var a = SCREEN[k], b = SCREEN[k + 1], anims = [], top = null;
    if (phoneScreen && phoneScreen.animate) {
      try {
        var t = tapTarget(k), T = { duration: LEN, fill: 'both', easing: 'linear' };
        if (t) anims.push(t.animate([{ transform: 'none' }, { transform: 'scale(.94)', offset: .22 }, { transform: 'none', offset: .5 }, { transform: 'none' }], T));
        if (a !== b && t) {
          var box = boxOf(t).clip, full = 'inset(0% 0% 0% 0% round 0px)';
          top = screens[b];
          top.classList.add('hs-leaving');
          top.style.zIndex = '2';
          anims.push(top.animate([
            { clipPath: box, transform: 'scale(.98)', opacity: 0, offset: 0 },
            { clipPath: box, transform: 'scale(.98)', opacity: 1, offset: .14, easing: EASE },
            { clipPath: full, transform: 'none', opacity: 1 }], T));
          anims.push(screens[a].animate([
            { transform: 'none', opacity: 1, offset: 0 },
            { transform: 'none', opacity: 1, offset: .14, easing: EASE },
            { transform: 'scale(.94)', opacity: 0 }], T));
        }
        anims.forEach(function (x) { x.pause(); });
      } catch (e) { anims.forEach(function (x) { x.cancel(); }); anims = []; }
    }
    pair = { k: k, anims: anims, top: top };
  }
  // Show the scroll position u (0 to N-1, in scenes).
  function paint(u) {
    var k = Math.max(0, Math.min(N - 2, Math.floor(u))), t = u - k;
    var f = clamp((t - DWELL) / (1 - 2 * DWELL));
    var same = SCREEN[k] === SCREEN[k + 1];
    if (f <= 0 || f >= 1 || same) {
      // At rest on a scene (or a change on the same screen, which its own
      // CSS animates): no move under way.
      dropPair();
      setScene(f < 0.5 ? k : k + 1);
    } else {
      if (!pair || pair.k !== k) { settle(); setScene(k); buildPair(k); }
      for (var i = 0; i < pair.anims.length; i++) pair.anims[i].currentTime = f * LEN;
    }
    setCaption(f < 0.5 ? k : k + 1);
  }
  // `shown` glides toward the scroll position instead of jumping to it.
  var shown = 0, raf = 0, last = 0;
  function frame(time) {
    raf = 0;
    if (!pinned) return;
    var dt = last ? Math.min(64, time - last) : 16;
    last = time;
    var target = progress();
    // Damped follow: covers ~63% of the gap every 160ms.
    shown += (target - shown) * (1 - Math.exp(-dt / 160));
    if (Math.abs(target - shown) < 0.0003) shown = target;
    paint(shown * (N - 1));
    if (shown !== target) raf = requestAnimationFrame(frame);
    else last = 0;
  }
  // Where the page is in the run, kept as it scrolls: by the time a resize
  // event arrives the stage has already changed size.
  var lastRun = -1;
  function kick() { lastRun = inRun(); if (pinned && !raf) raf = requestAnimationFrame(frame); }
  window.addEventListener('wheel', function () { unpinnedAt = -1; }, { passive: true });
  window.addEventListener('touchmove', function () { unpinnedAt = -1; }, { passive: true });
  window.addEventListener('scroll', kick, { passive: true });

  // Playing on its own, for when it can't pin.
  function stop() { clearTimeout(timer); timer = null; }
  function play() {
    stop();
    if (pinned || reduce.matches || !onScreen || paused) return;
    timer = setTimeout(function () { show((scene + 1) % N); play(); }, scene === N - 1 ? 3200 : 2400);
  }

  // Where the page was in the phone's run before a layout, so a resize (or a
  // reload, below) keeps the same place in it.
  function inRun() {
    if (!pinned) return -1;
    var r = run(), p = r > 0 ? (stickTop() - stage.getBoundingClientRect().top) / r : -1;
    return p >= 0 && p <= 1 ? p : -1;
  }
  function goTo(p) {
    var y = window.scrollY + stage.getBoundingClientRect().top - stickTop() + run() * p;
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: Math.max(0, Math.round(y)), behavior: 'instant' });
  }
  var unpinnedAt = -1;
  function layout(keep) {
    if (keep === undefined) keep = inRun();
    navH = nav ? nav.getBoundingClientRect().height : 0;
    document.documentElement.style.setProperty('--pin-top', navH + 'px');
    // Measure with the pin off, so the sizes are the content's own.
    stickCache = null;
    dropPair();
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
    // Unpinned by a resize while on the phone: back where it was if it pins
    // again before the page is scrolled.
    if (keep < 0 && pinned) keep = unpinnedAt;
    unpinnedAt = !pinned && keep >= 0 ? keep : -1;
    if (!pinned && keep >= 0) stage.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    if (hero) hero.classList.toggle('v2-hero-pinned', pinned && twoCol);
    if (reduce.matches) { stop(); show(REST); }
    else if (pinned) {
      stop(); settle(); stickCache = null;
      if (keep >= 0) goTo(keep);
      lastRun = inRun();
      shown = progress();
      paint(shown * (N - 1));
    }
    else play();
  }

  if (dotsBox) {
    dotsBox.hidden = false;
    Array.prototype.forEach.call(dots, function (d, i) {
      d.addEventListener('click', function () {
        if (pinned) {
          // Scroll to that scene; the phone follows on the way.
          var y = window.scrollY + stage.getBoundingClientRect().top - stickTop() + run() * (i / (N - 1));
          window.scrollTo({ top: Math.max(0, Math.round(y)), behavior: 'smooth' });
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

  // A phone's toolbar grows and shrinks the window as you scroll; that is no
  // reason to redo the layout (and jump the page). On touch screens only a
  // change in width or a big change in height counts; elsewhere any does.
  var resizeTimer = null, lastW = window.innerWidth, lastH = window.innerHeight;
  var keepAt = -1;
  window.addEventListener('resize', function () {
    // Where it was before this resize started moving things.
    if (!resizeTimer) keepAt = lastRun;
    clearTimeout(resizeTimer);
    stickCache = null; // a phone toolbar changes where the block sticks
    resizeTimer = setTimeout(function () {
      var touch = matchMedia('(pointer: coarse)').matches;
      resizeTimer = null;
      if (window.innerWidth === lastW && (window.innerHeight === lastH || (touch && Math.abs(window.innerHeight - lastH) < 160))) { keepAt = -1; kick(); return; }
      lastW = window.innerWidth; lastH = window.innerHeight;
      layout(keepAt);
      keepAt = -1;
    }, 120);
  });
  if (reduce.addEventListener) reduce.addEventListener('change', function () { layout(); });

  // A reload: the browser would put the page back before the stage has its
  // pinned height (so somewhere else in it). Its place in the run is saved
  // as the page is left and put back here instead.
  var KEY = 'jpn_hero_run';
  var saved = -1;
  try {
    var nav0 = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    var reloaded = nav0 ? nav0.type === 'reload' || nav0.type === 'back_forward' : false;
    var v = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (reloaded && v !== null && !location.hash) saved = parseFloat(v);
  } catch (e) { /* storage blocked: the browser's own restore stands */ }
  window.addEventListener('pagehide', function () {
    try { var p = inRun(); if (p >= 0) sessionStorage.setItem(KEY, String(p)); } catch (e) {}
  });

  setScene(0);
  stage.classList.add('hs-ready');
  layout(saved >= 0 ? saved : -1);
  if (saved >= 0) {
    // The browser's own restore can land after this; put it back once more.
    // Not if the visitor has started scrolling meanwhile.
    var putAt = window.scrollY;
    window.addEventListener('load', function () { if (pinned && Math.abs(window.scrollY - putAt) < 2) { goTo(saved); shown = progress(); paint(shown * (N - 1)); } });
  }
})();
