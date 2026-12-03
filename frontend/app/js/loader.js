/* ==========================================================================
   Orbix boot loader: the controller half of the loading screen.

   Watches three real signals and reports them to window.OrbixBoot (the
   overlay built by boot-ui.js, which owns every visual and every timing):
     1 page ready:  DOMContentLoaded + document.fonts.ready (fonts capped at 1500 ms)
     2 data ready:  #view-body's aria-busy is no longer "true" (shell.js sets
                    "false" after the first view renders, or after its error state)
     3 wheel ready: nav#wheel's data-renderer is "3d" or "2d" (wheel.js; "pending"
                    until the 3D scene has a frame or the 2D fallback takes over)
   Stages are reported in order: setStage() gets the highest stage whose earlier
   stages are all complete. Stage 3 calls hide(). At 8 s: setSlow(true); at 15 s:
   hide() regardless, so the app's own error states stay reachable.
   Does nothing without window.OrbixBoot; never throws into the page.
   ========================================================================== */
(function () {
  "use strict";
  try {
    var boot = window.OrbixBoot;
    if (!boot || typeof boot.setStage !== "function") return;

    var FONTS_CAP_MS = 1500, SLOW_MS = 8000, GIVE_UP_MS = 15000;
    var pageReady = false, dataReady = false, wheelReady = false;
    var reported = -1, done = false;
    var slowTimer = 0, giveUpTimer = 0, observer = null;

    function call(name, arg) {
      try { if (typeof boot[name] === "function") return boot[name](arg); } catch (e) { /* the overlay's own failsafe covers it */ }
    }

    function checkData() {
      var body = document.getElementById("view-body");
      if (body && body.getAttribute("aria-busy") !== "true") dataReady = true;
    }
    function checkWheel() {
      var wheel = document.getElementById("wheel");
      var r = wheel && wheel.getAttribute("data-renderer");
      if (r === "3d" || r === "2d") wheelReady = true;
    }

    function finish() {
      if (done) return;
      done = true;
      clearTimeout(slowTimer); clearTimeout(giveUpTimer);
      if (observer) { observer.disconnect(); observer = null; }
      var p = call("hide");
      if (p && typeof p.then === "function") p.then(null, function () {});
    }

    function update() {
      if (done) return;
      checkData(); checkWheel();
      var stage = pageReady ? (dataReady ? (wheelReady ? 3 : 2) : 1) : 0;
      if (stage > reported) { reported = stage; call("setStage", stage); }
      if (stage === 3) finish();
    }

    // Timers: run from script start
    slowTimer = setTimeout(function () { if (!done) call("setSlow", true); }, SLOW_MS);
    giveUpTimer = setTimeout(finish, GIVE_UP_MS);

    // Stage 1: DOM parsed, then fonts (capped so a missing font cannot stall boot)
    function onDom() {
      var settled = false;
      function fontsDone() { if (settled) return; settled = true; pageReady = true; update(); }
      setTimeout(fontsDone, FONTS_CAP_MS);
      try {
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(fontsDone, fontsDone);
        else fontsDone();
      } catch (e) { fontsDone(); }
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onDom, { once: true });
    else onDom();

    // Stages 2 and 3: attribute changes on #view-body and nav#wheel (checked once now)
    function observe() {
      if (done || observer || !window.MutationObserver) return;
      var body = document.getElementById("view-body"), wheel = document.getElementById("wheel");
      observer = new MutationObserver(update);
      if (body) observer.observe(body, { attributes: true, attributeFilter: ["aria-busy"] });
      if (wheel) observer.observe(wheel, { attributes: true, attributeFilter: ["data-renderer"] });
    }
    observe();
    if (!observer) document.addEventListener("DOMContentLoaded", observe, { once: true });
    update();

    // Back/forward cache: a restored page never shows a stale overlay
    window.addEventListener("pageshow", function (event) {
      if (!event.persisted) return;
      var visible = true;
      try { visible = typeof boot.isVisible === "function" ? boot.isVisible() : true; } catch (e) {}
      if (visible) { done = false; finish(); }
    });
  } catch (e) { /* never break the app; boot-ui.js has its own 15 s failsafe */ }
})();
