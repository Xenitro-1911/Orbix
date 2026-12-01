/* ==========================================================================
   Orbix theme switch: the "venom" transition.

   Contract (other scripts rely on it):
     window.Orbix.setTheme('light' | 'dark', originEl?)
     window.Orbix.getTheme()
     document events: "orbix:theme" {detail:{theme}}, "orbix:vt-start", "orbix:vt-end"

   Tiers, each feature-detected on its own:
     venom  View Transitions + CSS Paint Worklet: paint(venom) masks the old snapshot
     goo    View Transitions, no Paint Worklet: same field drawn to a canvas mask
     circle No View Transitions: circular clip-path overlay in the new theme colour
     fade   prefers-reduced-motion: short cross-fade (or an instant swap)
   ========================================================================== */
(function () {
  "use strict";

  var root = document.documentElement;
  var STORAGE_KEY = "orbix-theme";
  var DURATION = 1300;                       // keep in sync with --dur-venom
  var EASE = [0.62, 0.02, 0.26, 1];          // keep in sync with --ease-venom
  var WORKLET_URL = new URL("venom.worklet.js", document.currentScript ? document.currentScript.src : location.href).href;

  var reduceMotion = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  var hasVT = typeof document.startViewTransition === "function";
  var hasPaint = !!(window.CSS && CSS.paintWorklet &&
    (CSS.supports("mask-image", "paint(venom)") || CSS.supports("-webkit-mask-image", "paint(venom)")));

  var current = null;        // running ViewTransition
  var pending = null;        // theme the running transition is heading to
  var token = 0;             // guards against stale finish handlers
  var workletPromise = null;
  var gooPromise = null;

  /* ---------- Theme state ---------- */
  function getTheme() {
    return pending || (root.getAttribute("data-theme") === "dark" ? "dark" : "light");
  }

  function apply(theme) {
    root.setAttribute("data-theme", theme);
    try { localStorage.setItem(STORAGE_KEY, theme); } catch (e) { /* storage blocked */ }
    syncToggles(theme);
    // Synchronous, so listeners repaint before the new snapshot is taken
    document.dispatchEvent(new CustomEvent("orbix:theme", { detail: { theme: theme } }));
  }

  function syncToggles(theme) {
    var label = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    var toggles = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < toggles.length; i++) toggles[i].setAttribute("aria-label", label);
  }

  /* ---------- Lazy loading of the mask code (before the first click) ---------- */
  function registerProps() {
    if (!window.CSS || !CSS.registerProperty) return;
    ["--venom-x", "--venom-y", "--venom-seed"].forEach(function (name) {
      try { CSS.registerProperty({ name: name, syntax: "<number>", inherits: true, initialValue: "0" }); }
      catch (e) { /* already registered */ }
    });
  }

  function loadWorklet() {
    if (!hasPaint) return Promise.reject(new Error("no paint worklet"));
    if (!workletPromise) {
      registerProps();
      workletPromise = CSS.paintWorklet.addModule(WORKLET_URL).then(function () { return true; });
      workletPromise.catch(function () { hasPaint = false; });
    }
    return workletPromise;
  }

  function loadGoo() {
    if (window.OrbixVenom) return Promise.resolve(window.OrbixVenom);
    if (!gooPromise) {
      gooPromise = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = WORKLET_URL;
        s.onload = function () { window.OrbixVenom ? resolve(window.OrbixVenom) : reject(); };
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    return gooPromise;
  }

  function preload() {
    if (!hasVT || reduceMotion.matches || root.getAttribute("data-fx") === "off") return;
    (hasPaint ? loadWorklet() : loadGoo()).catch(function () {});
  }

  function within(promise, ms) {
    return Promise.race([
      promise.then(function () { return true; }, function () { return false; }),
      new Promise(function (r) { setTimeout(function () { r(false); }, ms); }),
    ]);
  }

  /* ---------- Easing: the same cubic-bezier as --ease-venom, for JS tiers ---------- */
  function bezier(p1x, p1y, p2x, p2y) {
    function a(a1, a2) { return 1 - 3 * a2 + 3 * a1; }
    function b(a1, a2) { return 3 * a2 - 6 * a1; }
    function c(a1) { return 3 * a1; }
    function at(t, a1, a2) { return ((a(a1, a2) * t + b(a1, a2)) * t + c(a1)) * t; }
    function slope(t, a1, a2) { return 3 * a(a1, a2) * t * t + 2 * b(a1, a2) * t + c(a1); }
    return function (x) {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      var t = x;
      for (var i = 0; i < 8; i++) {           // Newton-Raphson
        var s = slope(t, p1x, p2x);
        if (Math.abs(s) < 1e-6) break;
        t -= (at(t, p1x, p2x) - x) / s;
      }
      if (t < 0 || t > 1 || Math.abs(at(t, p1x, p2x) - x) > 1e-4) {   // bisection fallback
        var lo = 0, hi = 1; t = x;
        for (var k = 0; k < 30; k++) {
          var v = at(t, p1x, p2x);
          if (Math.abs(v - x) < 1e-6) break;
          if (v < x) lo = t; else hi = t;
          t = (lo + hi) / 2;
        }
      }
      return at(t, p1y, p2y);
    };
  }
  var ease = bezier(EASE[0], EASE[1], EASE[2], EASE[3]);

  /* ---------- Transition helpers ---------- */
  function originOf(el) {
    if (el && el.getBoundingClientRect) {
      var r = el.getBoundingClientRect();
      if (r.width || r.height) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    var t = document.querySelector("[data-theme-toggle]");
    if (t && t !== el) return originOf(t);
    return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }

  function beginBusy(tier) {
    var wasBusy = root.hasAttribute("data-vt");
    root.setAttribute("data-vt", tier);
    if (!wasBusy) document.dispatchEvent(new CustomEvent("orbix:vt-start", { detail: { theme: pending } }));
  }

  function endBusy(myToken) {
    if (myToken !== token) return;        // a newer transition owns the state now
    current = null;
    pending = null;
    root.removeAttribute("data-vt");
    root.style.removeProperty("--venom-x");
    root.style.removeProperty("--venom-y");
    root.style.removeProperty("--venom-seed");
    root.style.removeProperty("--venom-mask");
    document.dispatchEvent(new CustomEvent("orbix:vt-end", { detail: { theme: getTheme() } }));
  }

  /* Tier "goo": draw the field into a small canvas each frame and use it as the mask */
  function runGoo(myToken, origin, seed) {
    var V = window.OrbixVenom;
    if (!V) return;
    var SCALE = 4;                                  // 1/4 res; upscaling softens the edge
    var w = Math.max(1, Math.ceil(window.innerWidth / SCALE));
    var h = Math.max(1, Math.ceil(window.innerHeight / SCALE));
    var canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    var ctx = canvas.getContext("2d");
    var cell = Math.max(2, Math.round(V.cellSize(w * SCALE, h * SCALE) / SCALE));
    var field = V.buildField(w, h, cell, origin.x / SCALE, origin.y / SCALE, seed);
    var start = performance.now();

    function frame(now) {
      if (myToken !== token || !root.hasAttribute("data-vt")) return;
      var p = ease(Math.min(1, (now - start) / DURATION));
      ctx.clearRect(0, 0, w, h);
      V.drawMask(ctx, field, p);
      root.style.setProperty("--venom-mask", "url(" + canvas.toDataURL() + ")");
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  /* Tier "circle": no View Transitions, so cover with the new colour, swap, fade out */
  function runCircle(next, origin, myToken) {
    var overlay = document.createElement("div");
    overlay.className = "venom-circle";
    overlay.setAttribute("data-theme", next);      // resolves var(--bg) in the new theme
    overlay.setAttribute("aria-hidden", "true");
    var r = Math.hypot(Math.max(origin.x, innerWidth - origin.x), Math.max(origin.y, innerHeight - origin.y));
    var at = " at " + origin.x + "px " + origin.y + "px)";
    document.body.appendChild(overlay);

    function finish() { overlay.remove(); endBusy(myToken); }
    if (!overlay.animate) { apply(next); finish(); return; }

    var grow = overlay.animate(
      [{ clipPath: "circle(0px" + at }, { clipPath: "circle(" + r + "px" + at }],
      { duration: 800, easing: "cubic-bezier(" + EASE.join(",") + ")", fill: "forwards" }
    );
    grow.onfinish = function () {
      apply(next);
      var fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: "ease", fill: "forwards" });
      fade.onfinish = finish;
    };
    current = { skipTransition: function () { grow.cancel(); apply(next); finish(); } };
  }

  /* ---------- Public: setTheme ---------- */
  function setTheme(next, originEl) {
    if (next !== "light" && next !== "dark") return;

    // A second toggle mid-transition: finish the old one instantly, then start fresh
    if (current) {
      try { current.skipTransition(); } catch (e) { /* already done */ }
    }
    if (next === getTheme()) {          // already there (or already heading there)
      if (!current) apply(next);         // re-persist the explicit choice
      return;
    }

    var origin = originOf(originEl);
    var myToken = ++token;
    pending = next;

    // Reduced motion or ?fx=off: short fade with View Transitions, otherwise an instant swap
    if (reduceMotion.matches || root.getAttribute("data-fx") === "off") {
      if (!hasVT) { pending = null; apply(next); return; }   // instant swap, no busy state
      beginBusy("fade");
      start(next, myToken);
      return;
    }

    if (!hasVT) {
      beginBusy("circle");
      runCircle(next, origin, myToken);
      return;
    }

    var seed = (Math.random() * 1e6) | 0;
    root.style.setProperty("--venom-x", String(Math.round(origin.x)));
    root.style.setProperty("--venom-y", String(Math.round(origin.y)));
    root.style.setProperty("--venom-seed", String(seed));

    // Use the best tier that is ready (preloaded on idle; brief wait otherwise)
    var ready = hasPaint ? within(loadWorklet(), 250) : within(loadGoo(), 250);
    ready.then(function (ok) {
      if (myToken !== token) return;
      var tier = ok ? (hasPaint ? "venom" : "goo") : "fade";
      beginBusy(tier);
      var vt = start(next, myToken);
      if (tier === "goo") {
        vt.ready.then(function () { runGoo(myToken, origin, seed); }, function () {});
      }
    });
  }

  function start(next, myToken) {
    var vt = document.startViewTransition(function () { apply(next); });
    current = vt;
    vt.ready.catch(function () {});
    vt.updateCallbackDone.catch(function () {});
    vt.finished.finally(function () { endBusy(myToken); });
    return vt;
  }

  /* ---------- Wiring ---------- */
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-theme-toggle]");
    if (!btn) return;
    setTheme(getTheme() === "dark" ? "light" : "dark", btn);
  });

  // Warm the worklet when someone approaches the toggle, and on idle
  document.addEventListener("pointerover", function (e) {
    if (e.target.closest && e.target.closest("[data-theme-toggle]")) preload();
  }, { passive: true });
  document.addEventListener("focusin", function (e) {
    if (e.target.closest && e.target.closest("[data-theme-toggle]")) preload();
  });
  if ("requestIdleCallback" in window) requestIdleCallback(preload, { timeout: 2500 });
  else setTimeout(preload, 1200);

  // Follow the OS setting only while the visitor has not chosen a theme
  if (window.matchMedia) {
    var osDark = matchMedia("(prefers-color-scheme: dark)");
    var onOS = function () {
      var saved = null;
      try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) {}
      if (!saved && !current) {
        root.setAttribute("data-theme", osDark.matches ? "dark" : "light");
        syncToggles(getTheme());
        document.dispatchEvent(new CustomEvent("orbix:theme", { detail: { theme: getTheme() } }));
      }
    };
    if (osDark.addEventListener) osDark.addEventListener("change", onOS);
  }

  syncToggles(getTheme());

  window.Orbix = Object.assign(window.Orbix || {}, { setTheme: setTheme, getTheme: getTheme });
})();
