/*
 * Orbix boot overlay: the visual half of the loading screen.
 *
 * Classic BLOCKING script, first child of <body>. It injects its own <style>
 * and the overlay DOM synchronously (first painted frame), then exposes:
 *
 *   window.OrbixBoot.setStage(n)  0 starting, 1 page ready, 2 data ready, 3 wheel ready
 *   window.OrbixBoot.setSlow(on)  "taking longer" message + Reload button
 *   window.OrbixBoot.hide()       Promise, resolves once the overlay is removed
 *   window.OrbixBoot.isVisible()  boolean
 *
 * All motion is CSS (animations/transitions driven by data-stage, data-ready,
 * data-slow and data-state on the overlay root). Only transform, opacity and
 * stroke-dashoffset are animated. The one JS touch on motion is the Web
 * Animations API, used twice and only when available: to scale the orbit's
 * playback rate in the slow state (keeps the angle continuous) and to
 * decelerate the dot to rest at its logo angle when the wheel is ready.
 *
 * ---------------------------------------------------------------------------
 * GEOMETRY (SVG viewBox "-100 -100 200 200", centre = 0,0)
 *
 * Logo (topbar): viewBox 24, ring r10 stroke 2 at (12,12), dot r3.25 at
 * (17,7) -> offset (+5,-5) from the ring centre. Drawn here at scale 4.5:
 *   ring   r = 10   * 4.5 = 45      stroke = 2    * 4.5 = 9
 *   dot    r = 3.25 * 4.5 = 14.625  at (+22.5, -22.5)  (angle -45deg, R 31.82)
 *   ring circumference  2*PI*45 = 282.7433   (MARK_C)
 *
 * Outer stage ring: r = 80, stroke 2
 *   circumference       2*PI*80 = 502.6548   (OUT_C)
 *   one third           502.6548 / 3 = 167.5516
 *   stroke-dashoffset per stage (dasharray "OUT_C OUT_C", circle rotated -90
 *   so the arc starts at 12 o'clock and runs clockwise):
 *     stage 0: 502.6548 (hidden)   stage 1: 335.1032 (1/3)
 *     stage 2: 167.5516 (2/3)      stage 3: 0 (closed)
 *   Nodes (r 5): node1 at 4 o'clock (69.282, 40), node2 at 8 o'clock
 *   (-69.282, 40), node3 at 12 o'clock (0, -80). The arc of stage k ends
 *   exactly on node k.
 * ---------------------------------------------------------------------------
 */
(function () {
  "use strict";

  var doc = document;
  var win = window;
  var body = doc.body;

  function noop() {}
  function noopApi() {
    return {
      setStage: noop,
      setSlow: noop,
      hide: function () { return Promise.resolve(); },
      isVisible: function () { return false; }
    };
  }

  // Double-inclusion guard, and a harmless stub if there is no <body> yet.
  if (win.OrbixBoot) return;
  if (!body) { win.OrbixBoot = noopApi(); return; }

  /* ---------------------------------------------------------------- tuning */
  var MIN_MS = 900;        // minimum visible time from creation (intro length)
  var READY_MS = 1000;     // stage 3 -> exit start: arc closes (700) + ready beat
  var READY_REDUCED_MS = 350;
  var EXIT_MS = 320;       // overlay fade-out
  var FAILSAFE_MS = 15000; // JS failsafe (CSS failsafe uses the same value)
  var SLOW_RATE = 0.7;     // orbit playback rate in the slow state
  var ORBIT_SPEED = 180;   // deg/s, matches the 2 s period in the CSS
  var TEXTS = ["Starting up", "Loading your companies", "Building the solar system", "Ready"];
  var SLOW_TEXT = "Taking longer than usual. Is the server running?";

  var E = "cubic-bezier(0.22, 1, 0.36, 1)"; // the one shared easing family

  /* ------------------------------------------------------------------- CSS */
  var css = [
    ".ob-root{position:fixed;inset:0;z-index:2147483000;contain:strict;",
    "background:var(--bg,#0c0c0d);color:var(--ink,#f7f7f5);",
    "opacity:1;outline:none;user-select:none;-webkit-user-select:none;cursor:default;",
    "transition:opacity " + EXIT_MS + "ms ease;",
    "animation:ob-failsafe 0.001s linear " + FAILSAFE_MS + "ms forwards}",
    ".ob-root[data-state=exit]{opacity:0;pointer-events:none}",
    "@keyframes ob-failsafe{to{visibility:hidden;pointer-events:none}}",

    ".ob-c{position:absolute;inset:0;display:flex;flex-direction:column;",
    "align-items:center;justify-content:center;",
    "transform:scale(1);transform-origin:50% 50%;",
    "transition:transform " + EXIT_MS + "ms cubic-bezier(0.4,0,0.2,1)}",
    ".ob-root[data-state=exit] .ob-c{transform:scale(1.03)}",

    ".ob-stage{position:relative;width:clamp(220px,46vmin,400px);aspect-ratio:1/1}",
    ".ob-svg{position:relative;display:block;width:100%;height:100%;overflow:visible}",

    /* glow: opacity only. base glow + a separate pulse layer for the ready beat */
    ".ob-glow,.ob-pulse{position:absolute;left:-30%;top:-30%;width:160%;height:160%;",
    "pointer-events:none;border-radius:50%}",
    ".ob-glow{background:radial-gradient(circle,color-mix(in srgb,var(--accent,#ff6b3d) 24%,transparent) 0,transparent 62%);",
    "opacity:0.55;animation:ob-fade 800ms " + E + " both}",
    ".ob-pulse{background:radial-gradient(circle,color-mix(in srgb,var(--accent,#ff6b3d) 42%,transparent) 0,transparent 62%);opacity:0}",
    ".ob-root[data-ready] .ob-pulse{animation:ob-glow 900ms ease-in-out 350ms both}",

    /* outer ring: track draws in, progress arc follows the stage */
    ".ob-track,.ob-arc{fill:none;stroke-width:2}",
    ".ob-track{stroke:color-mix(in srgb,var(--ink,#f7f7f5) 16%,transparent);",
    "stroke-dasharray:502.6548 502.6548;stroke-dashoffset:0;",
    "animation:ob-draw-out 800ms " + E + " both}",
    ".ob-arc{stroke:var(--accent,#ff6b3d);stroke-dasharray:502.6548 502.6548;",
    "stroke-dashoffset:502.6548;transition:stroke-dashoffset 700ms " + E + "}",
    ".ob-root[data-stage=\"1\"] .ob-arc{stroke-dashoffset:335.1032}",
    ".ob-root[data-stage=\"2\"] .ob-arc{stroke-dashoffset:167.5516}",
    ".ob-root[data-stage=\"3\"] .ob-arc{stroke-dashoffset:0}",
    "@keyframes ob-draw-out{from{stroke-dashoffset:502.6548}to{stroke-dashoffset:0}}",

    /* nodes */
    ".ob-node{animation:ob-fade 350ms " + E + " both}",
    ".ob-n1{animation-delay:450ms}.ob-n2{animation-delay:510ms}.ob-n3{animation-delay:570ms}",
    ".ob-nd-line,.ob-nd-dot,.ob-nd-ring{transform-box:fill-box;transform-origin:center}",
    ".ob-nd-line{fill:var(--bg,#0c0c0d);stroke:color-mix(in srgb,var(--ink-2,#a6a49e) 70%,transparent);stroke-width:1.5}",
    ".ob-nd-dot{fill:var(--accent,#ff6b3d);opacity:0;transform:scale(1);",
    "transition:opacity 200ms ease var(--d,0ms)}",
    ".ob-nd-ring{fill:none;stroke:var(--accent,#ff6b3d);stroke-width:1.5;opacity:0}",
    ".ob-node.on .ob-nd-dot{opacity:1;animation:ob-settle 420ms " + E + " var(--d,0ms) both}",
    ".ob-node.on .ob-nd-ring{animation:ob-ping 600ms " + E + " var(--d,0ms) both}",
    "@keyframes ob-settle{from{transform:scale(0.6)}60%{transform:scale(1.18)}to{transform:scale(1)}}",
    "@keyframes ob-ping{from{transform:scale(1);opacity:0.9}to{transform:scale(2.2);opacity:0}}",

    /* the mark */
    ".ob-mark-ring{fill:none;stroke:var(--ink,#f7f7f5);stroke-width:9;",
    "stroke-dasharray:282.7433 282.7433;stroke-dashoffset:0;",
    "animation:ob-draw-mark 700ms " + E + " 120ms both}",
    "@keyframes ob-draw-mark{from{stroke-dashoffset:282.7433}to{stroke-dashoffset:0}}",
    /* orbit group: bbox is symmetric about (0,0) thanks to the anchor circle,
       so fill-box + center rotates about the exact ring centre. Period 2 s
       (180 deg/s). accel: quadratic ease-in 0 -> 49.5deg in 550 ms ends at
       exactly 180 deg/s (49.5 = 180*0.55/2); spin continues from 49.5deg. */
    ".ob-orbit{transform-box:fill-box;transform-origin:center;will-change:transform;",
    "animation:ob-fade 300ms " + E + " 350ms both,",
    "ob-accel 550ms cubic-bezier(0.3333,0,0.6667,0.3333) 350ms both,",
    "ob-spin 2s linear 900ms infinite}",
    ".ob-root[data-ready] .ob-orbit{will-change:auto}",
    "@keyframes ob-accel{from{transform:rotate(0deg)}to{transform:rotate(49.5deg)}}",
    "@keyframes ob-spin{from{transform:rotate(49.5deg)}to{transform:rotate(409.5deg)}}",
    ".ob-anchor{fill:none}",
    ".ob-dot{fill:var(--accent,#ff6b3d)}",
    ".ob-tail{fill:var(--accent,#ff6b3d);opacity:1;transition:opacity 250ms ease}",
    ".ob-root[data-ready] .ob-tail{opacity:0}",

    /* wordmark + status */
    ".ob-word{margin:clamp(14px,3.2vmin,28px) 0 0;font-family:var(--font-display,\"Fraunces\",Georgia,serif);",
    "font-size:clamp(1.9rem,5.4vmin,2.6rem);font-weight:560;line-height:1.1;",
    "letter-spacing:var(--tracking-head,-0.02em);color:var(--ink,#f7f7f5);",
    "transform-origin:50% 50%;animation:ob-word 700ms " + E + " 300ms both}",
    "@keyframes ob-word{from{opacity:0;transform:translateY(8px) scaleX(1.04)}to{opacity:1;transform:none}}",
    ".ob-statusbox{position:relative;width:min(90vw,26rem);height:1.75rem;margin-top:0.75rem;",
    "animation:ob-fade 300ms " + E + " 600ms both}",
    ".ob-status{position:absolute;inset:0;overflow:hidden}",
    ".ob-t{position:absolute;left:0;right:0;top:0;height:1.75rem;line-height:1.75rem;text-align:center;",
    "white-space:nowrap;font-family:var(--font-text,\"Instrument Sans\",system-ui,sans-serif);",
    "font-size:0.95rem;color:var(--ink-2,#a6a49e)}",
    ".ob-t.in{animation:ob-in 250ms " + E + " both}",
    ".ob-t.out{animation:ob-out 250ms " + E + " both}",
    "@keyframes ob-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}",
    "@keyframes ob-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(-8px)}}",

    /* slow state: absolutely placed under the status line, never shifts layout */
    ".ob-slow{position:absolute;left:0;right:0;top:calc(100% + 0.9rem);display:flex;flex-direction:column;",
    "align-items:center;opacity:0;visibility:hidden;transform:translateY(6px);",
    "transition:opacity 300ms " + E + ",transform 300ms " + E + ",visibility 0s linear 300ms}",
    ".ob-root[data-slow] .ob-slow{opacity:1;visibility:visible;transform:none;transition-delay:0s}",
    ".ob-slow-t{margin:0;text-align:center;font-family:var(--font-text,\"Instrument Sans\",system-ui,sans-serif);",
    "font-size:0.9rem;line-height:1.45;color:var(--ink-2,#a6a49e)}",
    ".ob-btn{margin-top:0.9rem;padding:0.6rem 1.4rem;border:0;border-radius:999px;cursor:pointer;",
    "font-family:var(--font-text,\"Instrument Sans\",system-ui,sans-serif);font-size:0.9rem;font-weight:600;",
    "background:var(--accent,#ff6b3d);color:var(--on-accent,#170a04)}",
    ".ob-btn:focus-visible{outline:2px solid var(--ink,#f7f7f5);outline-offset:3px}",

    "@keyframes ob-fade{from{opacity:0}to{opacity:1}}",
    "@keyframes ob-glow{0%{opacity:0}40%{opacity:0.9}100%{opacity:0}}",

    /* reduced motion: static composition, final states, instant swaps.
       (.ob-root's own failsafe animation is deliberately left alone) */
    "@media (prefers-reduced-motion:reduce){",
    ".ob-c,.ob-c *{animation:none !important;transition:none !important}",
    ".ob-root{transition:none}",
    ".ob-orbit{transform:none;will-change:auto}",
    ".ob-root[data-ready] .ob-pulse{opacity:0}",
    ".ob-t.out{display:none}",
    "}"
  ].join("");

  /* ------------------------------------------------------------------- DOM */
  var NS = "http://www.w3.org/2000/svg";
  var svgHTML = [
    '<svg class="ob-svg" viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">',
    '<circle class="ob-track" r="80" transform="rotate(-90)"/>',
    '<circle class="ob-arc" r="80" transform="rotate(-90)"/>',
    '<g class="ob-node ob-n1" transform="translate(69.282 40)"><circle class="ob-nd-line" r="5"/><circle class="ob-nd-dot" r="5"/><circle class="ob-nd-ring" r="5"/></g>',
    '<g class="ob-node ob-n2" transform="translate(-69.282 40)"><circle class="ob-nd-line" r="5"/><circle class="ob-nd-dot" r="5"/><circle class="ob-nd-ring" r="5"/></g>',
    '<g class="ob-node ob-n3" transform="translate(0 -80)"><circle class="ob-nd-line" r="5"/><circle class="ob-nd-dot" r="5"/><circle class="ob-nd-ring" r="5"/></g>',
    '<circle class="ob-mark-ring" r="45" transform="rotate(-90)"/>',
    '<g class="ob-orbit">',
    '<circle class="ob-anchor" r="60"/>',
    '<g class="ob-tail">',
    '<circle cx="22.5" cy="-22.5" r="12.5" fill-opacity="0.4" transform="rotate(-14)"/>',
    '<circle cx="22.5" cy="-22.5" r="10.5" fill-opacity="0.22" transform="rotate(-28)"/>',
    '<circle cx="22.5" cy="-22.5" r="8.5" fill-opacity="0.1" transform="rotate(-42)"/>',
    '</g>',
    '<circle class="ob-dot" cx="22.5" cy="-22.5" r="14.625"/>',
    '</g>',
    '</svg>'
  ].join("");

  var styleEl = null;
  var root = null;
  var orbit = null;
  var statusEl = null;
  var slowTextEl = null;
  var nodes = [];
  var created = nowMs();
  var stage = 0;
  var stage3At = 0;
  var slow = false;
  var removed = false;
  var exiting = false;
  var hidePromise = null;
  var resolveHide = null;
  var exitTimer = 0;
  var removeTimer = 0;
  var failTimer = 0;
  var slowClearTimer = 0;
  var observer = null;
  var inerted = [];
  var tmpTabindexEl = null;

  function nowMs() {
    return (win.performance && performance.now) ? performance.now() : Date.now();
  }
  function reduced() {
    try { return !!(win.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches); }
    catch (e) { return false; }
  }

  function build() {
    styleEl = doc.createElement("style");
    styleEl.setAttribute("data-orbix-boot", "");
    styleEl.textContent = css;
    (doc.head || doc.documentElement).appendChild(styleEl);

    root = doc.createElement("div");
    root.className = "ob-root";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Loading Orbix");
    root.setAttribute("tabindex", "-1");
    root.setAttribute("data-stage", "0");
    root.innerHTML =
      '<div class="ob-c">' +
        '<div class="ob-stage"><div class="ob-glow"></div><div class="ob-pulse"></div>' + svgHTML + '</div>' +
        '<div class="ob-word">Orbix</div>' +
        '<div class="ob-statusbox">' +
          '<div class="ob-status" role="status" aria-live="polite"><span class="ob-t">' + TEXTS[0] + '</span></div>' +
          '<div class="ob-slow"><p class="ob-slow-t" role="status" aria-live="polite"></p>' +
          '<button type="button" class="ob-btn">Reload</button></div>' +
        '</div>' +
      '</div>';
    body.insertBefore(root, body.firstChild);

    orbit = root.querySelector(".ob-orbit");
    statusEl = root.querySelector(".ob-status");
    slowTextEl = root.querySelector(".ob-slow-t");
    nodes = [root.querySelector(".ob-n1"), root.querySelector(".ob-n2"), root.querySelector(".ob-n3")];
    root.querySelector(".ob-btn").addEventListener("click", function () { win.location.reload(); });
    try { root.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  /* ----------------------------------------------------------------- inert */
  function applyInert() {
    if (removed) return;
    try {
      var sel = [".topbar", "#wheel", "#view", ".skip-link"];
      for (var i = 0; i < sel.length; i++) {
        var el = doc.querySelector(sel[i]);
        if (el && !el.hasAttribute("inert") && inerted.indexOf(el) < 0) {
          el.setAttribute("inert", "");
          inerted.push(el);
        }
      }
    } catch (e) { /* never throw from the overlay */ }
  }
  function restoreInert() {
    for (var i = 0; i < inerted.length; i++) {
      try { inerted[i].removeAttribute("inert"); } catch (e) { /* ignore */ }
    }
    inerted = [];
  }
  function onLoadSweep() { applyInert(); }

  /* ----------------------------------------------------------------- orbit */
  function orbitAnims() {
    try { return orbit && orbit.getAnimations ? orbit.getAnimations() : []; }
    catch (e) { return []; }
  }
  function setOrbitRate(rate) {
    var a = orbitAnims();
    for (var i = 0; i < a.length; i++) {
      if (a[i].animationName === "ob-spin" && a[i].updatePlaybackRate) {
        try { a[i].updatePlaybackRate(rate); } catch (e) { /* ignore */ }
      }
    }
  }
  function currentAngle() {
    var m = "none";
    try { m = getComputedStyle(orbit).transform; } catch (e) { /* ignore */ }
    if (!m || m === "none") return 0;
    var v = m.match(/matrix\(([^)]+)\)/);
    if (!v) return 0;
    var p = v[1].split(",");
    var a = Math.atan2(parseFloat(p[1]), parseFloat(p[0])) * 180 / Math.PI;
    if (!isFinite(a)) return 0;
    return a < 0 ? a + 360 : a;
  }
  // Decelerate the dot to rest at 0 deg (a multiple of 360): the final frame
  // is the real logo. Only the rotation animations are cancelled; the opacity
  // intro on the group keeps running.
  function decelOrbit() {
    if (!orbit || reduced() || !orbit.animate) return;
    var a = currentAngle();
    var anims = orbitAnims();
    var i;
    for (i = 0; i < anims.length; i++) {
      var n = anims[i].animationName;
      if (n === "ob-spin" || n === "ob-accel") { try { anims[i].cancel(); } catch (e) { /* ignore */ } }
    }
    if (a < 1 || a > 359) return; // already at rest
    var delta = 360 - a;
    if (delta < 45) delta += 360;
    var t = Math.max(600, Math.min(1100, 2 * delta / ORBIT_SPEED * 1000));
    try {
      orbit.animate(
        [{ transform: "rotate(" + a + "deg)" }, { transform: "rotate(" + (a + delta) + "deg)" }],
        // quadratic ease-out: starts at roughly orbit speed, ends at rest
        { duration: t, easing: "cubic-bezier(0.3333,0.6667,0.6667,1)", fill: "forwards" }
      );
    } catch (e) { /* ignore */ }
  }

  /* ----------------------------------------------------------------- stage */
  function swapText(text) {
    var old = statusEl.querySelectorAll(".ob-t");
    var i;
    for (i = 0; i < old.length; i++) {
      if (old[i].classList.contains("out")) {
        statusEl.removeChild(old[i]);
      } else {
        old[i].className = "ob-t out";
        old[i].setAttribute("aria-hidden", "true");
        (function (el) {
          setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 280);
        })(old[i]);
      }
    }
    var s = doc.createElement("span");
    s.className = "ob-t in";
    s.textContent = text;
    statusEl.appendChild(s);
  }

  function setStage(n) {
    try {
      if (removed || exiting || !root) return;
      n = Math.floor(Number(n));
      if (!isFinite(n)) return;
      if (n > 3) n = 3;
      if (n <= stage) { applyInert(); return; }
      var prev = stage;
      stage = n;
      applyInert();

      // light every newly reached node; delays stagger a multi-stage jump
      for (var k = prev + 1; k <= n; k++) {
        var node = nodes[k - 1];
        if (node) {
          node.style.setProperty("--d", (380 + (k - prev - 1) * 220) + "ms");
          node.classList.add("on");
        }
      }
      root.setAttribute("data-stage", String(n));
      swapText(TEXTS[n]);
      if (n === 3) {
        stage3At = nowMs();
        root.setAttribute("data-ready", "");
        decelOrbit();
      }
    } catch (e) { /* never throw */ }
  }

  function setSlow(on) {
    try {
      if (removed || exiting || !root) return;
      on = !!on;
      if (on === slow) return;
      slow = on;
      clearTimeout(slowClearTimer);
      if (on) {
        slowTextEl.textContent = SLOW_TEXT;
        root.setAttribute("data-slow", "");
        if (stage < 3) setOrbitRate(SLOW_RATE);
      } else {
        root.removeAttribute("data-slow");
        setOrbitRate(1);
        slowClearTimer = setTimeout(function () {
          if (!slow && slowTextEl) slowTextEl.textContent = "";
        }, 320);
      }
    } catch (e) { /* never throw */ }
  }

  /* ------------------------------------------------------------------ exit */
  function destroy() {
    if (removed) return;
    removed = true;
    exiting = true;
    clearTimeout(exitTimer);
    clearTimeout(removeTimer);
    clearTimeout(failTimer);
    clearTimeout(slowClearTimer);
    try { doc.removeEventListener("DOMContentLoaded", onLoadSweep); } catch (e) { /* ignore */ }
    try { win.removeEventListener("load", onLoadSweep); } catch (e) { /* ignore */ }
    try { win.removeEventListener("pageshow", onPageShow); } catch (e) { /* ignore */ }
    try { if (observer) observer.disconnect(); } catch (e) { /* ignore */ }
    observer = null;
    restoreInert();
    var hadFocus = false;
    try {
      var ae = doc.activeElement;
      hadFocus = !ae || ae === body || ae === doc.documentElement || (root && root.contains(ae));
    } catch (e) { hadFocus = true; }
    try { if (root && root.parentNode) root.parentNode.removeChild(root); } catch (e) { /* ignore */ }
    try { if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl); } catch (e) { /* ignore */ }
    root = orbit = statusEl = slowTextEl = styleEl = null;
    nodes = [];
    if (hadFocus) {
      try {
        var v = doc.getElementById("view");
        if (v) {
          if (!v.hasAttribute("tabindex")) {
            v.setAttribute("tabindex", "-1");
            tmpTabindexEl = v;
            v.addEventListener("blur", function onBlur() {
              v.removeEventListener("blur", onBlur);
              if (tmpTabindexEl === v) { v.removeAttribute("tabindex"); tmpTabindexEl = null; }
            });
          }
          v.focus({ preventScroll: true });
        }
      } catch (e) { /* ignore */ }
    }
    if (!hidePromise) hidePromise = Promise.resolve();
    if (resolveHide) { var r = resolveHide; resolveHide = null; r(); }
  }

  function startExit() {
    if (removed || exiting) return;
    if (!root || reduced()) { destroy(); return; }
    exiting = true;
    clearTimeout(exitTimer);
    root.setAttribute("data-state", "exit");
    removeTimer = setTimeout(destroy, EXIT_MS + 60);
  }

  function hide() {
    if (hidePromise) return hidePromise;
    hidePromise = new Promise(function (resolve) {
      resolveHide = resolve;
      try {
        var at = created + MIN_MS;
        if (stage >= 3) at = Math.max(at, stage3At + (reduced() ? READY_REDUCED_MS : READY_MS));
        exitTimer = setTimeout(startExit, Math.max(0, at - nowMs()));
      } catch (e) { destroy(); }
    });
    return hidePromise;
  }

  function isVisible() { return !removed; }

  function onPageShow(e) {
    if (e && e.persisted) destroy();
  }

  /* ------------------------------------------------------------------ boot */
  try {
    build();
    applyInert();
    win.OrbixBoot = { setStage: setStage, setSlow: setSlow, hide: hide, isVisible: isVisible };
    if (win.MutationObserver) {
      observer = new MutationObserver(applyInert);
      observer.observe(body, { childList: true });
    }
    doc.addEventListener("DOMContentLoaded", onLoadSweep);
    win.addEventListener("load", onLoadSweep);
    win.addEventListener("pageshow", onPageShow);
    failTimer = setTimeout(function () {
      if (removed) return;
      clearTimeout(exitTimer);
      if (!hidePromise) hidePromise = Promise.resolve();
      startExit();
    }, FAILSAFE_MS);
  } catch (err) {
    // Never leave the app blocked behind a half-built overlay.
    try { destroy(); } catch (e2) { /* ignore */ }
    win.OrbixBoot = win.OrbixBoot || noopApi();
  }
})();
