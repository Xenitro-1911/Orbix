/* ==========================================================================
   Orbix wheel: the app's navigation dial, drawn as a small solar system.

   A half-circle pinned to the left edge (centre on the edge): the centre is
   the SUN, the main orbit carries one PLANET per view. Under 720px the sun
   sits at the bottom edge and the planets ride the arc above it. The active
   planet rests at 3 o'clock (12 o'clock on phones), magnified, haloed, with
   its label; neighbours shrink and dim with depth.

   Input: mouse wheel over the dial only, pointer drag, touch swipe,
   ArrowUp/Down (Left/Right on the arc), Home/End, click. Number keys 1-9
   are handled by shell.js. Motion: spring detents with velocity inertia;
   reduced motion snaps instantly.

   Ambience (all optional, all off with ?fx=off): a two-layer starfield with
   slow parallax against the dial's rotation, inner satellites on faint rings
   (CSS, transform only) and a rare comet. One shared rAF loop drives the
   spring, the parallax and the comet. Everything pauses while the tab is
   hidden or a venom theme switch runs ("orbix:vt-start" / "orbix:vt-end");
   with prefers-reduced-motion nothing moves.

   Internal API (used by shell.js):
     OrbixWheel.create(navEl, { items:[{id,label,icon}], onPick(index) })
       -> { setItems(items), spinTo(index, instant), focus() }
   ========================================================================== */
(function () {
  "use strict";

  /* ---------- Tunables ---------- */
  var T = {
    stepDeg: 22,          // angle between neighbouring planets (left-edge dial)
    arcStepDeg: 26,       // the same on the bottom arc (phones): planets are closer together
    itemRadius: 0.72,     // main orbit as a share of the dial radius (left edge)
    arcItemRadius: 0.74,  // main orbit on the bottom arc (phones)
    stiffness: 190,       // spring towards the detent
    damping: 19,          // < 2*sqrt(stiffness): a small detent overshoot, then rest
    throwFactor: 0.16,    // seconds of velocity projected when a drag is released
    rubber: 0.35,         // resistance past the first/last planet
    wheelLine: 0.0038,    // index per wheel pixel for smooth (trackpad) scrolling
    wheelSnapMs: 130,     // idle time before a trackpad scroll snaps
    magnify: 0.34,        // extra scale of the planet at the active position
    depthScale: 0.7,      // scale of a planet at full depth (before magnify)
    depthSteps: 3.2,      // steps from the active spot at which depth is full
    dimMin: 0.55,         // lowest opacity of a visible planet (icons stay >= 3:1)
    fadeDeg: 84,          // planets beyond this angle are hidden (left-edge dial)
    arcFadeDeg: 68,       // the same on the bottom arc
    labelSteps: 2,        // labels show within this many steps of the active spot
    commitAt: 0.12,       // the view commits once the dial is this close to its detent

    /* ambience */
    dprCap: 1.5,          // starfield canvases never render above this pixel ratio
    pixelBudget: 1200000, // and never above this many pixels per canvas
    starDensity: 1.5,     // stars per 10,000 css px2 (far layer; near layer is 40% of it)
    parallaxFar: 0.12,    // share of the dial's rotation the far stars follow
    parallaxNear: 0.26,   // share of the dial's rotation the near stars follow
    driftFar: 0.2,        // deg/s of slow star drift, far layer
    driftNear: 0.45,      // deg/s, near layer
    ambientFps: 30,       // ambience (drift, comet) refresh rate
    cometFirstMs: 9000,   // delay before the first comet
    cometMinMs: 25000,    // shortest gap between comets
    cometJitterMs: 20000, // extra random gap on top of the minimum
    cometDurMs: 2600,     // one comet streak
    cometTravel: 0.55     // comet path length as a share of the dial radius
  };

  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  var narrow = window.matchMedia("(max-width: 719.98px)");

  // ?fx=off keeps the wheel but drops the starfield, satellites and comet
  var FX = true;
  try { FX = new URLSearchParams(location.search).get("fx") !== "off"; } catch (e) { /* keep ambience */ }

  // Stable planet per view id; unknown ids fall back to their position
  var PLANETS = { overview: 1, invoices: 2, import: 3, add: 4, insights: 5, payments: 6, setup: 7, account: 8 };
  // Inner orbits: [share of dial radius, period in seconds, direction]
  var SATS = [[0.22, 46, "normal"], [0.34, 74, "reverse"], [0.47, 112, "normal"]];
  var RINGS = [0.58, 0.72, 0.86];       // static orbit rings (0.72 is the main orbit)

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function rng(seed) {                  // mulberry32: the same sky on every redraw
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function create(nav, opts) {
    var items = [];
    var n = 0;
    var pos = 0, vel = 0, target = 0;     // positions are in item units
    var raf = 0, last = 0;
    var free = false;                     // dragging or trackpad scrolling: no spring
    var committed = -1;
    var lastDetent = 0;
    var geo = { cx: 0, cy: 0, r: 0, horizontal: false, step: T.stepDeg };
    var onPick = opts.onPick || function () {};
    var busy = false;                     // a venom theme switch is running

    // ---- DOM ----
    var rings = RINGS.map(function (k) {
      return '<i class="wheel__orbit' + (k === 0.72 ? " wheel__orbit--main" : "") + '" style="--k:' + k + '"></i>';
    }).join("");
    var sats = SATS.map(function (s) {
      return '<i class="wheel__sat" style="--k:' + s[0] + ";--t:" + s[1] + "s;--dir:" + s[2] + '"><i></i></i>';
    }).join("");
    nav.innerHTML =
      '<div class="wheel__dial glass" aria-hidden="true">' +
        '<canvas class="wheel__stars wheel__stars--far"></canvas>' +
        '<canvas class="wheel__stars wheel__stars--near"></canvas>' +
        '<div class="wheel__orbits">' + rings + "</div>" +
        '<div class="wheel__ticks"></div>' +
        '<div class="wheel__sats">' + sats + "</div>" +
        '<span class="wheel__comet"></span>' +
        '<div class="wheel__sun"><i class="wheel__corona wheel__corona--far"></i>' +
          '<i class="wheel__corona"></i><i class="wheel__core"></i></div>' +
      "</div>" +
      '<span class="wheel__notch" aria-hidden="true"></span>' +
      '<ul class="wheel__list" role="listbox" tabindex="0" aria-label="Views"></ul>';
    var dial = nav.querySelector(".wheel__dial");
    var ticks = nav.querySelector(".wheel__ticks");
    var notch = nav.querySelector(".wheel__notch");
    var list = nav.querySelector(".wheel__list");
    var starFar = nav.querySelector(".wheel__stars--far");
    var starNear = nav.querySelector(".wheel__stars--near");
    var comet = nav.querySelector(".wheel__comet");
    var opts_ = [];
    nav.classList.toggle("wheel--nofx", !FX);

    function planetHtml(p, icon) {
      return '<span class="wheel__icon" aria-hidden="true">' +
        (p === 5 ? '<i class="wheel__ring wheel__ring--back"></i>' : "") +
        '<i class="wheel__body"></i>' +
        (p === 5 ? '<i class="wheel__ring wheel__ring--front"></i>' : "") +
        (p === 6 ? '<i class="wheel__moon"><i></i></i>' : "") +
        '<span class="wheel__glyph">' + (icon || "") + "</span></span>";
    }

    function setItems(next) {
      items = next.slice();
      n = items.length;
      list.textContent = "";
      opts_ = items.map(function (it, i) {
        var p = PLANETS[it.id] || (i % 8) + 1;
        var li = document.createElement("li");
        li.className = "wheel__opt";
        li.id = "wheel-opt-" + it.id;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        if (i < 9) li.setAttribute("aria-keyshortcuts", String(i + 1));
        li.dataset.index = String(i);
        li.dataset.p = String(p);
        li.setAttribute("aria-setsize", String(next.length));
        li.setAttribute("aria-posinset", String(i + 1));
        li.innerHTML = planetHtml(p, it.icon) + '<span class="wheel__label"></span>';
        li.querySelector(".wheel__label").textContent = it.label;
        list.appendChild(li);
        return li;
      });
      target = clamp(Math.round(target), 0, Math.max(0, n - 1));
      pos = clamp(pos, 0, Math.max(0, n - 1));
      measure();
      select(Math.round(target));
      draw();
    }

    function select(i) {
      opts_.forEach(function (li, k) { li.setAttribute("aria-selected", k === i ? "true" : "false"); });
      if (opts_[i]) list.setAttribute("aria-activedescendant", opts_[i].id);
    }

    // ---- Geometry ----
    function measure() {
      geo.horizontal = narrow.matches;
      geo.step = geo.horizontal ? T.arcStepDeg : T.stepDeg;
      nav.classList.toggle("wheel--arc", geo.horizontal);
      list.setAttribute("aria-orientation", geo.horizontal ? "horizontal" : "vertical");
      var rect = dial.getBoundingClientRect();
      var navRect = nav.getBoundingClientRect();
      geo.r = rect.width / 2;
      // Centre of the circle (the sun), relative to the nav box
      geo.cx = rect.left - navRect.left + rect.width / 2;
      geo.cy = rect.top - navRect.top + rect.height / 2;
      geo.ir = geo.r * (geo.horizontal ? T.arcItemRadius : T.itemRadius);
      comet.style.width = clamp(geo.r * 0.3, 56, 120).toFixed(0) + "px";
      comet.style.marginLeft = "-" + comet.style.width;
      paintStars();
    }

    // ---- Starfield: two canvases, painted only on resize / theme change ----
    var starKey = "";
    function paintStars() {
      if (!FX || !geo.r) return;
      var css = geo.r * 2;
      var dpr = Math.min(T.dprCap, window.devicePixelRatio || 1);
      var px = css * css * dpr * dpr;
      if (px > T.pixelBudget) dpr *= Math.sqrt(T.pixelBudget / px);
      var key = [Math.round(css), dpr.toFixed(2), document.documentElement.getAttribute("data-theme")].join("|");
      if (key === starKey) return;
      starKey = key;
      drawLayer(starFar, css, dpr, 7, T.starDensity, 0.45, 0.85, 0.3, 0.75);
      drawLayer(starNear, css, dpr, 19, T.starDensity * 0.4, 0.9, 1.45, 0.5, 1);
    }
    function drawLayer(cv, css, dpr, seed, density, rMin, rMax, aMin, aMax) {
      var size = Math.max(1, Math.round(css * dpr));
      cv.width = size; cv.height = size;
      var ctx = cv.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, css, css);
      var colour = "#fff";
      try { colour = getComputedStyle(cv).color || colour; } catch (e) { /* default */ }
      ctx.fillStyle = colour;
      var rand = rng(seed);
      var R = css / 2, count = Math.round(css * css / 10000 * density);
      for (var i = 0; i < count; i++) {
        var a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * R * 0.97;
        ctx.globalAlpha = aMin + rand() * (aMax - aMin);
        ctx.beginPath();
        ctx.arc(R + d * Math.cos(a), R + d * Math.sin(a), rMin + rand() * (rMax - rMin), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (window.MutationObserver) {
      new MutationObserver(function () { starKey = ""; requestAnimationFrame(paintStars); })
        .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    // ---- Render: transforms and opacity only ----
    var drift = 0;                         // seconds of ambience clock
    function applyStars() {
      if (!FX) return;
      var still = reduce.matches;
      var rot = still ? 0 : pos * geo.step;
      var d = still ? 0 : drift;
      starFar.style.transform = "rotate(" + (-rot * T.parallaxFar + d * T.driftFar).toFixed(3) + "deg)";
      starNear.style.transform = "rotate(" + (-rot * T.parallaxNear + d * T.driftNear).toFixed(3) + "deg)";
    }

    function draw() {
      if (!n) return;
      var step = geo.step;
      ticks.style.transform = "rotate(" + (-pos * step).toFixed(3) + "deg)";
      applyStars();
      var cut = (geo.horizontal ? T.arcFadeDeg : T.fadeDeg) / step;
      for (var i = 0; i < n; i++) {
        var a = (i - pos) * step;                   // 0 = active position, positive = clockwise
        var rad = a * Math.PI / 180;
        var x, y;
        if (geo.horizontal) { x = geo.cx + geo.ir * Math.sin(rad); y = geo.cy - geo.ir * Math.cos(rad); }
        else { x = geo.cx + geo.ir * Math.cos(rad); y = geo.cy + geo.ir * Math.sin(rad); }
        var steps = Math.abs(a) / step;
        var near = Math.max(0, 1 - steps);          // 1 at the active spot
        var depth = smooth(steps / T.depthSteps);   // 0 at the active spot, 1 far away
        // Magnified at rest, smaller and dimmer with depth, gone past the arc's end
        var s = 1 - (1 - T.depthScale) * depth + T.magnify * smooth(near);
        var edge = clamp((cut - steps) / 0.9, 0, 1);
        var fade = (1 - (1 - T.dimMin) * depth) * edge;   // icons stay >= 3:1 while visible
        // Labels are drawn at full colour (AA) within two steps, hidden beyond.
        var labelO = clamp((T.labelSteps + 0.4 - steps) / 0.4, 0, 1) * (edge > 0.5 ? 1 : edge * 2);
        var li = opts_[i];
        li.style.transform = "translate(" + x.toFixed(2) + "px," + y.toFixed(2) + "px) scale(" + s.toFixed(4) + ")";
        li.style.setProperty("--near", near.toFixed(3));
        li.style.setProperty("--fade", fade.toFixed(3));
        li.style.setProperty("--label-o", labelO.toFixed(3));
        // Off the visible arc: not clickable, but still in the accessibility tree
        li.style.pointerEvents = fade < 0.02 ? "none" : "";
      }
    }

    // ---- The one shared loop: spring + ambience ----
    var lastAmb = 0;
    function paused() { return busy || document.hidden; }
    function ambienceOn() { return FX && !reduce.matches && !paused() && n > 0; }

    function frame(now) {
      raf = 0;
      var dt = last ? Math.min(0.032, (now - last) / 1000) : 1 / 60;
      last = now;
      var moving = free || Math.abs(target - pos) >= 0.0015 || Math.abs(vel) >= 0.01;
      if (moving) {
        if (!free) {
          var acc = T.stiffness * (target - pos) - T.damping * vel;
          vel += acc * dt;
          pos += vel * dt;
        }
        detentFeedback();
        draw();
        // Commit the view as the dial arrives, not after the last wobble
        if (!free && Math.round(target) !== committed && Math.abs(target - pos) < T.commitAt) settle();
        if (!free && Math.abs(target - pos) < 0.0015 && Math.abs(vel) < 0.01) {
          pos = target; vel = 0;
          draw();
          settle();
        }
      }
      var ambient = tickAmbience(now);
      if (!ambient && !(free || Math.abs(target - pos) >= 0.0015 || Math.abs(vel) >= 0.01)) {
        last = 0;
        return;
      }
      raf = requestAnimationFrame(frame);
    }
    function kick() { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } }

    // Drift and comet, throttled; returns true while the loop must keep running
    var cometAt = 0, cometRun = null;
    function tickAmbience(now) {
      if (!ambienceOn()) return false;
      if (lastAmb && now - lastAmb < 1000 / T.ambientFps - 2) return true;
      var dtA = lastAmb ? Math.min(0.1, (now - lastAmb) / 1000) : 0;
      lastAmb = now;
      drift = (drift + dtA) % 3600;
      applyStars();
      stepComet(now);
      return true;
    }

    function startComet(now) {
      var R = geo.r;
      if (!R) { cometAt = now + 4000; return; }
      // A streak along the rim, inside the visible half of the dial
      var span = geo.horizontal ? [-165, -15] : [-75, 75];
      var th = (span[0] + Math.random() * (span[1] - span[0])) * Math.PI / 180;
      var dirSign = Math.random() < 0.5 ? 1 : -1;
      var rho = R * (0.8 + Math.random() * 0.12);
      cometRun = {
        t0: now,
        x: R + rho * Math.cos(th), y: R + rho * Math.sin(th),
        dx: -Math.sin(th) * dirSign, dy: Math.cos(th) * dirSign,
        len: R * T.cometTravel
      };
      cometRun.ang = Math.atan2(cometRun.dy, cometRun.dx) * 180 / Math.PI;
    }
    function stepComet(now) {
      if (!cometAt) cometAt = now + T.cometFirstMs;
      if (!cometRun) {
        if (now >= cometAt) startComet(now);
        return;
      }
      var p = (now - cometRun.t0) / T.cometDurMs;
      if (p >= 1) { endComet(now); return; }
      var e = 1 - Math.pow(1 - p, 2);                   // ease-out travel
      var o = Math.sin(Math.PI * Math.pow(p, 0.8)) * 0.85;
      comet.style.transform = "translate(" + (cometRun.x + cometRun.dx * cometRun.len * e).toFixed(1) + "px," +
        (cometRun.y + cometRun.dy * cometRun.len * e).toFixed(1) + "px) rotate(" + cometRun.ang.toFixed(1) + "deg)";
      comet.style.opacity = o.toFixed(3);
    }
    function endComet(now) {
      cometRun = null;
      comet.style.opacity = "0";
      cometAt = (now || performance.now()) + T.cometMinMs + Math.random() * T.cometJitterMs;
    }

    function setPaused() {
      var p = paused();
      nav.classList.toggle("wheel--paused", p);
      if (p) { if (cometRun) endComet(); lastAmb = 0; }
      else {
        lastAmb = 0;
        cometAt = Math.max(cometAt, performance.now() + 3000);
        kick();
      }
    }
    document.addEventListener("visibilitychange", setPaused);
    document.addEventListener("orbix:vt-start", function () { busy = true; setPaused(); });
    document.addEventListener("orbix:vt-end", function () { busy = false; setPaused(); });
    var onReduce = function () { starKey = ""; draw(); if (!reduce.matches) kick(); };
    if (reduce.addEventListener) reduce.addEventListener("change", onReduce);

    function detentFeedback() {
      var d = Math.round(clamp(pos, 0, n - 1));
      if (d === lastDetent) return;
      lastDetent = d;
      select(d);
      if (reduce.matches || !notch.animate) return;
      // Visual tick: the notch blinks and nudges as each planet passes
      notch.animate(
        [{ opacity: 1, scale: "1.7" }, { opacity: 0.6, scale: "1" }],   // individual scale composes with the notch's transform
        { duration: 160, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
      );
    }

    function settle() {
      var i = Math.round(target);
      select(i);
      if (i !== committed) {
        committed = i;
        onPick(i, "wheel");
      }
    }

    function spinTo(i, instant) {
      i = clamp(i, 0, n - 1);
      target = i;
      committed = i;                  // the shell already knows about this index
      if (instant || reduce.matches) {
        pos = i; vel = 0; free = false;
        lastDetent = i;
        select(i);
        draw();
        return;
      }
      free = false;
      kick();
    }

    // User input picks a detent; the view commits when the dial settles
    function aim(i) {
      target = clamp(i, 0, n - 1);
      if (reduce.matches) { pos = target; vel = 0; draw(); select(target); settle(); return; }
      kick();
    }

    // ---- Pointer drag / touch swipe ----
    var drag = null;
    function angleOf(e) {
      var b = nav.getBoundingClientRect();
      var dx = e.clientX - (b.left + geo.cx), dy = e.clientY - (b.top + geo.cy);
      return geo.horizontal ? Math.atan2(dx, -dy) * 180 / Math.PI : Math.atan2(dy, dx) * 180 / Math.PI;
    }
    nav.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || !n) return;
      var opt = e.target.closest && e.target.closest(".wheel__opt");
      drag = { id: e.pointerId, angle: angleOf(e), x: e.clientX, y: e.clientY, moved: false,
               opt: opt, t: performance.now(), samples: [] };
      try { nav.setPointerCapture(e.pointerId); } catch (err) {}
      free = true; vel = 0;
    });
    nav.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.moved = true;
      var a = angleOf(e);
      var d = a - drag.angle;
      if (d > 180) d -= 360; else if (d < -180) d += 360;
      drag.angle = a;
      var delta = -d / geo.step;
      if ((pos < 0 && delta < 0) || (pos > n - 1 && delta > 0)) delta *= T.rubber;  // rubber band
      pos += delta;
      var now = performance.now();
      drag.samples.push({ t: now, p: pos });
      while (drag.samples.length > 1 && now - drag.samples[0].t > 90) drag.samples.shift();
      detentFeedback();
      draw();
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag;
      drag = null;
      free = false;
      if (!d.moved) {
        if (d.opt) pickNow(Number(d.opt.dataset.index), "wheel");   // a click commits at once
        else kick();
        return;
      }
      var s = d.samples;
      if (s.length > 1) {
        var span = (s[s.length - 1].t - s[0].t) / 1000;
        vel = span > 0 ? (s[s.length - 1].p - s[0].p) / span : 0;
      }
      aim(Math.round(clamp(pos + vel * T.throwFactor, 0, n - 1)));
    }
    nav.addEventListener("pointerup", endDrag);
    nav.addEventListener("pointercancel", endDrag);

    // ---- Mouse wheel: only while the pointer is over the dial ----
    var wheelTimer = 0;
    nav.addEventListener("wheel", function (e) {
      if (!n || e.ctrlKey) return;               // let pinch-zoom through
      e.preventDefault();
      var delta = geo.horizontal && Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (e.deltaMode === 1) delta *= 32;         // lines to pixels
      // A mouse notch (big, discrete) moves exactly one detent
      if (e.deltaMode !== 0 || Math.abs(delta) >= 50) {
        free = false;
        aim(Math.round(target) + (delta > 0 ? 1 : -1));
        return;
      }
      // Trackpad: follow freely, then snap
      free = true;
      var step = delta * T.wheelLine;
      if ((pos < 0 && step < 0) || (pos > n - 1 && step > 0)) step *= T.rubber;
      pos += step;
      vel = step * 60;
      detentFeedback();
      draw();
      kick();
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(function () {
        free = false;
        aim(Math.round(clamp(pos + vel * 0.05, 0, n - 1)));
      }, T.wheelSnapMs);
    }, { passive: false });

    // ---- Keyboard on the focused listbox ----
    list.addEventListener("keydown", function (e) {
      var i = Math.round(target), next = null;
      var back = geo.horizontal ? "ArrowLeft" : "ArrowUp";
      var fwd = geo.horizontal ? "ArrowRight" : "ArrowDown";
      if (e.key === back || e.key === "ArrowUp" || e.key === "ArrowLeft") next = i - 1;
      else if (e.key === fwd || e.key === "ArrowDown" || e.key === "ArrowRight") next = i + 1;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = n - 1;
      if (next === null) return;
      e.preventDefault();
      next = clamp(next, 0, n - 1);
      if (next === i) return;
      pickNow(next, "key");
    });

    // Keyboard and clicks commit at once; the dial catches up with a quick spring
    function pickNow(i, source) {
      i = clamp(i, 0, n - 1);
      if (i === committed && i === Math.round(target)) return;
      committed = i;
      target = i;
      select(i);
      if (reduce.matches) { pos = i; vel = 0; draw(); } else kick();
      onPick(i, source);
    }

    // ---- Resize / orientation ----
    function relayout() { measure(); draw(); }
    window.addEventListener("resize", relayout, { passive: true });
    if (narrow.addEventListener) narrow.addEventListener("change", relayout);
    if (window.ResizeObserver) new ResizeObserver(relayout).observe(dial);

    setItems(opts.items || []);
    setPaused();                           // sets the initial class and starts the ambience loop

    return {
      setItems: setItems,
      spinTo: spinTo,
      focus: function () { list.focus(); }
    };
  }

  window.OrbixWheel = { create: create, tunables: T };
})();
