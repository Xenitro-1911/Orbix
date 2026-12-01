/* ==========================================================================
   Orbix wheel: the app's navigation dial.

   A half-circle pinned to the left edge (centre on the edge). Under 720px it
   becomes an arc on the bottom edge. Items sit on the arc; the active one
   rests at 3 o'clock (12 o'clock on phones), magnified, with its label.

   Input: mouse wheel over the dial only, pointer drag, touch swipe,
   ArrowUp/Down (Left/Right on the arc), Home/End, click. Number keys 1-7
   are handled by shell.js. Motion: spring detents with velocity inertia;
   reduced motion snaps instantly.

   Internal API (used by shell.js):
     OrbixWheel.create(navEl, { items:[{id,label,icon}], onPick(index) })
       -> { setItems(items), spinTo(index, instant), focus() }
   ========================================================================== */
(function () {
  "use strict";

  /* ---------- Tunables ---------- */
  var T = {
    stepDeg: 22,          // angle between neighbouring items
    itemRadius: 0.72,     // item ring as a share of the dial radius (left edge)
    arcItemRadius: 0.74,  // item ring on the bottom arc (phones)
    stiffness: 190,       // spring towards the detent
    damping: 19,          // < 2*sqrt(stiffness): a small detent overshoot, then rest
    throwFactor: 0.16,    // seconds of velocity projected when a drag is released
    rubber: 0.35,         // resistance past the first/last item
    wheelLine: 0.0038,    // index per wheel pixel for smooth (trackpad) scrolling
    wheelSnapMs: 130,     // idle time before a trackpad scroll snaps
    magnify: 0.34,        // extra scale of the item at the active position
    fadeDeg: 84,          // items beyond this angle are hidden
    labelSteps: 2,        // labels show within this many steps of the active spot
    commitAt: 0.12        // the view commits once the dial is this close to its detent
  };

  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  var narrow = window.matchMedia("(max-width: 719.98px)");

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function create(nav, opts) {
    var items = [];
    var n = 0;
    var pos = 0, vel = 0, target = 0;     // positions are in item units
    var raf = 0, last = 0;
    var free = false;                     // dragging or trackpad scrolling: no spring
    var committed = -1;
    var lastDetent = 0;
    var geo = { cx: 0, cy: 0, r: 0, horizontal: false };
    var onPick = opts.onPick || function () {};

    // ---- DOM ----
    nav.innerHTML =
      '<div class="wheel__dial glass" aria-hidden="true">' +
        '<div class="wheel__ticks"></div>' +
        '<div class="wheel__glow"></div>' +
      "</div>" +
      '<span class="wheel__notch" aria-hidden="true"></span>' +
      '<ul class="wheel__list" role="listbox" tabindex="0" aria-label="Views"></ul>';
    var dial = nav.querySelector(".wheel__dial");
    var ticks = nav.querySelector(".wheel__ticks");
    var notch = nav.querySelector(".wheel__notch");
    var list = nav.querySelector(".wheel__list");
    var opts_ = [];

    function setItems(next) {
      items = next.slice();
      n = items.length;
      list.textContent = "";
      opts_ = items.map(function (it, i) {
        var li = document.createElement("li");
        li.className = "wheel__opt";
        li.id = "wheel-opt-" + it.id;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        if (i < 9) li.setAttribute("aria-keyshortcuts", String(i + 1));
        li.dataset.index = String(i);
        li.setAttribute("aria-setsize", String(next.length));
        li.setAttribute("aria-posinset", String(i + 1));
        li.innerHTML = '<span class="wheel__icon" aria-hidden="true">' + (it.icon || "") + "</span>" +
          '<span class="wheel__label"></span>';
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
      nav.classList.toggle("wheel--arc", geo.horizontal);
      list.setAttribute("aria-orientation", geo.horizontal ? "horizontal" : "vertical");
      var rect = dial.getBoundingClientRect();
      var navRect = nav.getBoundingClientRect();
      geo.r = rect.width / 2;
      // Centre of the circle, relative to the nav box
      geo.cx = rect.left - navRect.left + rect.width / 2;
      geo.cy = rect.top - navRect.top + rect.height / 2;
      geo.ir = geo.r * (geo.horizontal ? T.arcItemRadius : T.itemRadius);
    }

    // ---- Render: transforms and opacity only ----
    function draw() {
      if (!n) return;
      var rot = -pos * T.stepDeg;
      ticks.style.transform = "rotate(" + rot.toFixed(3) + "deg)";
      for (var i = 0; i < n; i++) {
        var a = (i - pos) * T.stepDeg;              // 0 = active position, positive = clockwise
        var rad = a * Math.PI / 180;
        var x, y;
        if (geo.horizontal) { x = geo.cx + geo.ir * Math.sin(rad); y = geo.cy - geo.ir * Math.cos(rad); }
        else { x = geo.cx + geo.ir * Math.cos(rad); y = geo.cy + geo.ir * Math.sin(rad); }
        var near = Math.max(0, 1 - Math.abs(a) / T.stepDeg);      // 1 at the active spot
        var s = 1 + T.magnify * near * near * (3 - 2 * near);      // smooth magnification
        var steps = Math.abs(a) / T.stepDeg;
        var cut = (geo.horizontal ? 62 : T.fadeDeg) / T.stepDeg;
        // Icons fade from full to 0.55 (still >= 3:1), then vanish past the edge.
        // Labels are drawn at full colour (AA) within two steps, hidden beyond.
        var fade = steps <= 2 ? 1 : steps >= cut ? 0 : Math.max(0.55, 1 - (steps - 2) * 0.3);
        var labelO = clamp((T.labelSteps + 0.4 - steps) / 0.4, 0, 1);
        var li = opts_[i];
        li.style.transform = "translate(" + x.toFixed(2) + "px," + y.toFixed(2) + "px) scale(" + s.toFixed(4) + ")";
        li.style.setProperty("--near", near.toFixed(3));
        li.style.setProperty("--fade", fade.toFixed(3));
        li.style.setProperty("--label-o", labelO.toFixed(3));
        // Off the visible arc: not clickable, but still in the accessibility tree
        li.style.pointerEvents = fade === 0 ? "none" : "";
      }
    }

    // ---- Physics loop ----
    function frame(now) {
      raf = 0;
      var dt = last ? Math.min(0.032, (now - last) / 1000) : 1 / 60;
      last = now;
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
        pos = target; vel = 0; last = 0;
        draw();
        settle();
        return;
      }
      raf = requestAnimationFrame(frame);
    }
    function kick() { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } }

    function detentFeedback() {
      var d = Math.round(clamp(pos, 0, n - 1));
      if (d === lastDetent) return;
      lastDetent = d;
      select(d);
      if (reduce.matches || !notch.animate) return;
      // Visual tick: the notch blinks and nudges as each item passes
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
      var delta = -d / T.stepDeg;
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

    return {
      setItems: setItems,
      spinTo: spinTo,
      focus: function () { list.focus(); }
    };
  }

  window.OrbixWheel = { create: create, tunables: T };
})();
