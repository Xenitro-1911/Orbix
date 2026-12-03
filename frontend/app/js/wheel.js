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

   3D layer (desktop, 720px+ wide and taller than 540px): a real Three.js
   solar system (vendor/three.module.js, loaded with a dynamic import) draws
   the scene, and the navigation stays real HTML <button> elements projected
   onto each planet. Camera elevation: CAMERA_ELEVATION_DEG, overridable with
   ?cam=<degrees>; the orbital plane is tilted so it is always seen from at
   least LAYOUT.viewDeg. Planets rest on evenly spaced rings in that one plane
   (solveLayout keeps planets and label pills apart). Planet models come from
   optional modules (planets-a.js, planets-b.js; see loadModels), with the
   built-in models as the per-view fallback. Every scene colour is read from
   the theme tokens and re-read on "orbix:theme" (models are rebuilt then).
   If WebGL, the import or the context fails, the 2D renderer below takes
   over; it is also the phone layout.

   Internal API (used by shell.js):
     OrbixWheel.create(navEl, { items:[{id,label,icon}], onPick(index) })
       -> { setItems(items), spinTo(index, instant), focus(), destroy() }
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
    sceneFps: 30,         // 3D scene refresh while idle (planet spin, drift); 60 while turning or easing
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

  var CAMERA_ELEVATION_DEG = 14;
  var LIGHT_DECAY = 0.35;               // sun light falloff exponent: soft, so outer planets stay lit
  // Exactly the URL of <link rel="modulepreload"> in app/index.html, so the preloaded module is reused
  var THREE_URL = new URL("/app/vendor/three.module.js", location.href).href;
  // ?wheel=2d forces the 2D fallback (Three.js is never imported); ?wheel=3d is the default
  var WHEEL_MODE = "3d";
  try { if (new URLSearchParams(location.search).get("wheel") === "2d") WHEEL_MODE = "2d"; } catch (e) { /* default */ }
  var SAFETY_MS = 4000;                 // no 3D frame by then: the 2D renderer takes over
  var threeLoad;

  /* ---------- Token colours for the 3D scene ----------
     The scene has no colour values of its own: everything is read from the
     theme tokens (--bg, --surface, --surface-2, --ink, --ink-2, --accent) and
     mixed like color-mix(in srgb, a t%, b). Re-read on every theme change. */
  function parseColour(value) {
    value = String(value || "").trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
    if (m) {
      var h = m[1].length === 3 ? m[1].replace(/(.)/g, "$1$1") : m[1];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(value);
    return m ? [+m[1], +m[2], +m[3]] : null;
  }
  function mixColour(a, b, t) {            // t of a, the rest b: color-mix(in srgb, a t, b)
    return [0, 1, 2].map(function (k) { return Math.round(a[k] * t + b[k] * (1 - t)); });
  }
  function hexColour(c) {
    return "#" + c.map(function (v) { return clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"); }).join("");
  }
  function rgbaColour(c, alpha) { return "rgba(" + c.join(",") + "," + alpha + ")"; }
  function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
  function readTokens(el) {
    var css = getComputedStyle(el), out = {};
    function tok(name, fallback) { return parseColour(css.getPropertyValue(name)) || (fallback && out[fallback]); }
    out.ink = tok("--ink") || [128, 128, 128];
    out.bg = tok("--bg", "ink"); out.surface = tok("--surface", "bg"); out.surface2 = tok("--surface-2", "surface");
    out.ink2 = tok("--ink-2", "ink"); out.accent = tok("--accent", "ink");
    // No --accent-2 token exists today: read it if a theme adds one, else accent mixed with ink-2
    out.accent2 = tok("--accent-2") || mixColour(out.accent, out.ink2, 0.5);
    // The light and the dark end of the theme, whichever way round it is
    out.light = luma(out.surface) >= luma(out.ink) ? out.surface : out.ink;
    out.night = out.light === out.surface ? out.ink : out.surface;
    if (luma(out.bg) < luma(out.night)) out.night = out.bg;
    return out;
  }
  // Planet base colours per view, all mixes of the tokens (index = planet id - 1).
  // Anchored on --ink, the end that contrasts with the sky in BOTH themes, so every
  // planet stays >= 2.4:1 against --bg (light) and >= 4.3:1 (dark).
  function planetColours(t) {
    return [
      t.accent,                              // 1 overview: ember home world, ice cap
      mixColour(t.accent, t.ink, 0.55),      // 2 invoices: rocky body, crater rims
      t.ink2,                                // 3 import: ash gas giant, bands
      mixColour(t.accent, t.ink2, 0.3),      // 4 add: dusky world, two moons
      mixColour(t.accent, t.surface2, 0.7),  // 5 insights: soft ember giant, broad ring
      mixColour(t.accent, t.ink2, 0.8),      // 6 payments: ember oblate giant, storm
      mixColour(t.accent, t.ink, 0.15),      // 7 setup: ink world, bright ribs
      mixColour(t.accent, t.ink2, 0.5)       // 8 account: rust faceted body
    ];
  }
  // The detail colour that reads best on a given base (contrast of relative luminance)
  function relLum(c) {
    var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function contrastOf(a, b) { var x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

  /* ---------- Planet model modules ----------
     After Three.js loads, /app/js/planets-a.js and planets-b.js are imported (each is
     optional). Each exports `models = { "<viewId>": build }`; build(THREE, ctx) returns
     { group, radius, tilt, spin, atmosphere?, update(dt, t, s), dispose() }. A view whose
     file, key, build() or update() fails uses the built-in model below and warns once. */
  var MODEL_URLS = ["planets-a.js", "planets-b.js"].map(function (f) { return new URL(f, document.currentScript.src).href; });
  var modelsLoad = null, warnedModels = {};
  var QUALITY = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4 || !FX ? "low" : "high";
  function loadModels() {
    if (modelsLoad) return modelsLoad;
    // allSettled by hand: a missing or broken file is simply skipped
    modelsLoad = Promise.all(MODEL_URLS.map(function (url) {
      return import(url).then(function (mod) { return mod; }, function () { return null; });
    })).then(function (mods) {
      var map = {};
      mods.forEach(function (mod) {
        var models = mod && mod.models;
        if (!models || typeof models !== "object") return;
        Object.keys(models).forEach(function (id) {
          if (!Object.prototype.hasOwnProperty.call(map, id) && typeof models[id] === "function") map[id] = models[id];
        });
      });
      return map;
    }, function () { return {}; });
    return modelsLoad;
  }
  function warnModel(id, why) {
    if (warnedModels[id]) return;
    warnedModels[id] = true;
    console.warn('[wheel] planet model for view "' + id + '": ' + why + "; using the built-in model.");
  }
  // Defensive shape check; strict on group and dispose, lenient (defaults) on the rest
  function validModel(raw) {
    if (!raw || typeof raw !== "object" || !raw.group || raw.group.isObject3D !== true || typeof raw.dispose !== "function") return null;
    function num(v, d) { return typeof v === "number" && isFinite(v) ? v : d; }
    var a = raw.atmosphere, atmosphere = null;
    if (a && typeof a === "object" && typeof a.color === "string" && /^#[0-9a-f]{6}$/i.test(a.color))
      atmosphere = { color: a.color, strength: clamp(num(a.strength, 0.5), 0, 1) };
    return {
      raw: raw, group: raw.group, atmosphere: atmosphere,
      radius: clamp(num(raw.radius, 0.7), 0.05, 1),
      tilt: clamp(num(raw.tilt, 0), -Math.PI, Math.PI),
      spin: clamp(num(raw.spin, 0), -6, 6),
      update: typeof raw.update === "function" ? raw.update : null,
      dispose: raw.dispose
    };
  }

  // LAYOUT-SOLVER-BEGIN
  /* ---------- Resting layout of the 3D system (pure maths: no Three.js, no DOM) ----------
     One orbital plane, tilted so it is seen from LAYOUT.viewDeg, with one evenly spaced
     ring per resting slot. Slot 0 (the selected view) sits at 3 o'clock on the inner
     ring, next views step down the front of the system, previous views up the back
     (labels on the sun side of each planet):
     slot s rests on ring (s > 0 ? 2s-1 : -2s) at angle sign(s) * (lead + (|s|-1) * sigma),
     where the first step (lead) is wider to clear the bigger selected planet. The inner radius
     leaves room for the selected label between the sun and the planet; ring spacing
     and sigma are searched so that, at rest, no planet overlaps another planet or any
     label and everything stays inside the column. Also run by the layout check script. */
  var LAYOUT = {
    viewDeg: 54,          // the orbital plane is seen from this elevation (camera elevation + plane tilt)
    sunR: 0.046,          // sun radius, as a share of the reference length min(H, 2.2 W)
    planetR: 0.04,        // planet size (radius of its unit sphere), same reference
    activeBoost: 0.42,    // extra size of the selected planet
    hoverBoost: 0.1,      // extra size while hovered or focused
    labelGap: 9.6,        // px between a planet's hit box and its label, on the sun side (0.6rem in app.css)
    sideGap: 12.8,        // the same for the selected planet (0.8rem)
    sunGap: 8,            // px between the sun and the selected label
    margin: 6             // px kept clear between planets and labels, and from the column's edges
  };
  function slotOf(rank, n) { return rank <= Math.floor(n / 2) ? rank : rank - n; }
  function ringOf(s) { return s > 0 ? 2 * s - 1 : -2 * s; }
  function angleOf(s, L) { return s === 0 ? 0 : (s > 0 ? 1 : -1) * (L.lead + (Math.abs(s) - 1) * L.sigma); }
  // Mirrors the scene's PerspectiveCamera (fov 24, distance 32, target offset so the sun sits near the left edge)
  function cameraModel(W, H, elevDeg) {
    var el = elevDeg * Math.PI / 180, tanH = Math.tan(12 * Math.PI / 180), aspect = W / Math.max(1, H);
    var offset = 32 * tanH * aspect * 0.88, sy = Math.sin(el), cy = Math.cos(el);
    var ey = sy * 32, ez = cy * 32;
    return {
      offset: offset,
      pxPerUnit: H / (2 * 32 * tanH),              // at the sun's depth
      tilt: Math.max(0, LAYOUT.viewDeg - elevDeg) * Math.PI / 180,
      project: function (x, y, z) {
        var vx = x - offset, vy = y - ey, vz = z - ez;
        var zc = -(vy * sy + vz * cy);               // depth along the view direction
        var yc = vy * cy - vz * sy;
        return { X: (vx / (zc * tanH * aspect) + 1) * W / 2, Y: (1 - yc / (zc * tanH)) * H / 2, z: zc };
      }
    };
  }
  // Point on the tilted plane: local (r cos a, 0, r sin a), plane turned about X by tilt
  function planePoint(r, angle, tilt, out) {
    var lz = r * Math.sin(angle);
    out.x = r * Math.cos(angle); out.y = -lz * Math.sin(tilt); out.z = lz * Math.cos(tilt);
    return out;
  }
  // Screen boxes of every resting slot; issues listed when report is true
  function layoutBoxes(o, L, report) {
    var cm = L.cam, n = o.n, items = [], p = { x: 0, y: 0, z: 0 }, M = LAYOUT.margin;
    var sun = cm.project(0, 0, 0);
    for (var rank = 0; rank < n; rank++) {
      var s = slotOf(rank, n), r = L.R0 + ringOf(s) * L.dR;
      planePoint(r, angleOf(s, L), cm.tilt, p);
      var q = cm.project(p.x, p.y, p.z);
      var rad = (s === 0 ? L.actPx : L.basePx) * 32 / q.z;     // projected radius of the unit sphere
      var hit = clamp(2 * rad, 44, 100), box;
      // Labels sit on the sun side of their planet, vertically centred on it
      var gap = s === 0 ? LAYOUT.sideGap : LAYOUT.labelGap, w = s === 0 ? o.selW : o.labelW, h = s === 0 ? o.selH : o.labelH;
      box = [q.X - hit / 2 - gap - w, q.Y - h / 2, q.X - hit / 2 - gap, q.Y + h / 2];
      items.push({ s: s, X: q.X, Y: q.Y, r: rad, box: box });
    }
    var overlap = 0, minGap = Infinity, issues = [];
    function note(gap, what, hard) {      // hard: checked, but not part of the spacing score
      if (gap < 0) { overlap += -gap; if (report) issues.push(what + " overlap by " + (-gap).toFixed(1) + "px"); }
      else if (!hard && gap < minGap) minGap = gap;
    }
    function boxGap(a, b) { return Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]); }
    function discBox(d, b) {
      var dx = Math.max(b[0] - d.X, 0, d.X - b[2]), dy = Math.max(b[1] - d.Y, 0, d.Y - b[3]);
      return (dx || dy) ? Math.hypot(dx, dy) - d.r : -d.r;
    }
    for (var i = 0; i < n; i++) {
      var a = items[i];
      // inside the column (hard: the nav covers the view beyond W)
      var out = Math.max(M - (a.X - a.r), (a.X + a.r) - (o.W - M), M - (a.Y - a.r), (a.Y + a.r) - (o.H - M),
        M - a.box[0], a.box[2] - (o.W - M), M - a.box[1], a.box[3] - (o.H - M));
      if (out > 0) { overlap += out * 4; if (report) issues.push("slot " + a.s + " outside the column by " + out.toFixed(1) + "px"); }
      note(Math.hypot(a.X - sun.X, a.Y - sun.Y) - a.r - L.sunPx - M, "slot " + a.s + " planet / sun", a.s === 0);
      if (a.s === 0) note(discBox({ X: sun.X, Y: sun.Y, r: L.sunPx }, a.box) - LAYOUT.sunGap + 0.5, "selected label / sun", true);
      for (var j = 0; j < n; j++) {
        if (j === i) continue;
        var b = items[j];
        if (j > i) {
          note(Math.hypot(a.X - b.X, a.Y - b.Y) - a.r - b.r - M, "planets " + a.s + "/" + b.s);
          note(boxGap(a.box, b.box) - M, "labels " + a.s + "/" + b.s);
        }
        note(discBox(a, b.box) - M, "planet " + a.s + " / label " + b.s);
      }
    }
    return { items: items, overlap: overlap, minGap: minGap === Infinity ? 0 : minGap, issues: issues };
  }
  // o: { W, H, elevDeg, n, labelW, labelH, selW, selH } (px). Returns world-unit radii and the angle step.
  function solveLayout(o) {
    var cm = cameraModel(o.W, o.H, o.elevDeg), P0 = cm.pxPerUnit, ref = Math.min(o.H, 2.2 * o.W);
    var sunPx = LAYOUT.sunR * ref, sunX = cm.project(0, 0, 0).X, basePx, actPx, R0px, best = null;
    function sizes(k) {                  // k < 1 only when the column is too small for full-size planets
      basePx = LAYOUT.planetR * ref * k; actPx = basePx * (1 + LAYOUT.activeBoost);
      R0px = sunPx + LAYOUT.sunGap + o.selW + LAYOUT.sideGap + clamp(2 * actPx, 44, 100) / 2;
      R0px = Math.max(sunPx + actPx + LAYOUT.margin, Math.min(R0px, o.W - LAYOUT.margin - actPx - sunX));
    }
    function make(dRpx, deg, extra) {
      return { cam: cm, R0: R0px / P0, dR: dRpx / P0, sigma: deg * Math.PI / 180, lead: (deg + extra) * Math.PI / 180,
               sunPx: sunPx, basePx: basePx, actPx: actPx, P0: P0, R0px: R0px, dRpx: dRpx, sigmaDeg: deg, leadDeg: deg + extra, tilt: cm.tilt };
    }
    sizes(1);
    if (o.n < 2) return make(40, 20, 0);
    // Coarse grid, then a fine pass around the best cell: about 4k evaluations per size step,
    // 8-60 ms in node. Runs only when the column or label sizes change (the result is cached).
    function search(d0, d1, dd, s0, s1, ds, e0, e1, de) {
      for (var dRpx = d0; dRpx <= d1; dRpx += dd)
        for (var deg = s0; deg <= s1; deg += ds)
          for (var extra = e0; extra <= e1; extra += de) {
            var L = make(dRpx, deg, extra), B = layoutBoxes(o, L, false);
            L.score = B.overlap > 0 ? -1000 * B.overlap : B.minGap - 0.05 * Math.abs(deg - 22) - 0.05 * extra;
            if (!best || L.score > best.score) best = L;
          }
    }
    for (var k = 1; k >= 0.69; k -= 0.1) {
      sizes(k); best = null;
      search(14, 122, 6, 6, 42, 3, 0, 36, 4);
      var c = best;
      search(Math.max(10, c.dRpx - 5), c.dRpx + 5, 1, Math.max(4, c.sigmaDeg - 2.5), c.sigmaDeg + 2.5, 0.5,
        Math.max(0, c.leadDeg - c.sigmaDeg - 3), c.leadDeg - c.sigmaDeg + 3, 1);
      best.sizeK = k;
      if (best.score >= 0) break;        // clear: keep this size
    }
    return best;
  }
  // LAYOUT-SOLVER-END

  // Camera elevation, with the ?cam=<degrees> override
  function cameraElevation() {
    var elevation = CAMERA_ELEVATION_DEG;
    try {
      var camParam = new URLSearchParams(location.search).get("cam");
      if (camParam !== null && camParam.trim() && isFinite(Number(camParam))) elevation = clamp(Number(camParam), 5, 90);
    } catch (e) { /* default */ }
    return elevation;
  }
  // Where planet i is drawn for a (fractional) wheel position, shared by the scene and the
  // pending layout: it glides from its slot to the next along the rings; the planet that
  // wraps from the far back to the far front travels round behind the sun instead
  function orbitPoint(i, position, count, L, out) {
    var baseIndex = Math.floor(position), fraction = position - baseIndex;
    var sA = slotOf(((i - baseIndex) % count + count) % count, count);
    var sB = slotOf(((i - baseIndex - 1) % count + count) % count, count);
    var aA = angleOf(sA, L), aB = angleOf(sB, L), turn = aB - aA;
    if (count > 1 && sB !== sA - 1) turn += turn > 0 ? -Math.PI * 2 : Math.PI * 2;
    var rA = L.R0 + ringOf(sA) * L.dR, rB = L.R0 + ringOf(sB) * L.dR;
    return planePoint(rA + (rB - rA) * fraction, aA + turn * fraction, L.tilt, out);
  }
  // Every label measured both ways (plain and selected pill) on a hidden probe, so the layout
  // holds whichever view is selected, without touching the real buttons
  function measureLabels(nav, items) {
    var lw = 0, lh = 0, sw = 0, sh = 0, list = nav.querySelector(".wheel__list");
    if (list) {
      var probe = document.createElement("li"), label = document.createElement("span");
      probe.className = "wheel__opt"; probe.setAttribute("aria-hidden", "true");
      probe.style.visibility = "hidden"; probe.style.transform = "none";
      label.className = "wheel__label"; probe.appendChild(label); list.appendChild(probe);
      items.forEach(function (item) {
        label.textContent = item.label || item.id || "";
        probe.classList.remove("is-selected");
        lw = Math.max(lw, label.offsetWidth); lh = Math.max(lh, label.offsetHeight);
        probe.classList.add("is-selected");
        sw = Math.max(sw, label.offsetWidth); sh = Math.max(sh, label.offsetHeight);
      });
      list.removeChild(probe);
    }
    lw = lw || 104; lh = lh || 26; sw = sw || 122; sh = sh || 32;
    return { labelW: Math.ceil(lw / 2) * 2, labelH: Math.ceil(lh / 2) * 2, selW: Math.ceil(sw / 2) * 2, selH: Math.ceil(sh / 2) * 2 };
  }
  // The scene and the pending layout solve the same inputs: solve once
  var solved = { key: "", L: null };
  function solveLayoutCached(W, H, n, sizes) {
    var o = { W: W, H: H, elevDeg: cameraElevation(), n: n,
              labelW: sizes.labelW, labelH: sizes.labelH, selW: sizes.selW, selH: sizes.selH };
    var key = [o.W, o.H, o.elevDeg, o.n, o.labelW, o.labelH, o.selW, o.selH].join("|");
    if (key !== solved.key || !solved.L) { solved.key = key; solved.L = solveLayout(o); }
    return { key: key, L: solved.L };
  }
  // The old renderer below remains live until a complete WebGL frame succeeds.
  // This scene shares its navigation state, spring and input handlers.
  function createSolarScene(THREE, nav, onLost, modelMap) {
    var elevation = cameraElevation();
    var renderer = new THREE.WebGLRenderer({ alpha: false, antialias: true, powerPreference: "low-power", preserveDrawingBuffer: true });
    var canvas = renderer.domElement;
    canvas.className = "wheel__scene";
    canvas.setAttribute("aria-hidden", "true");
    nav.prepend(canvas);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(24, 1, 0.1, 180);
    var el = elevation * Math.PI / 180;
    // Lights (colours and strengths from theme()): a weak ambient fill, the sun, and a
    // faint rim light from behind the system so night sides keep a readable silhouette
    var ambient = new THREE.AmbientLight(undefined, 0.3);
    var light = new THREE.PointLight(undefined, 1, 0, LIGHT_DECAY);
    light.position.set(0, 0, 0);
    var rimLight = new THREE.DirectionalLight(undefined, 0.6);
    rimLight.position.set(-5, 9, -26);                     // behind and above, as seen from the camera
    scene.add(ambient, light, rimLight);
    var resources = new Set(), ringResources = [];
    var bodies = [], rings = [], disposed = false;
    var width = 1, height = 1, cameraOffset = 0;
    var textures = [];
    var tokens = null, dark = false, modelsKey = "", lightE = Math.PI;
    var layout = null, layoutKey = "", clock = 0, lastT = 0, frames = 0;
    var cleanup;
    try {
    cleanup = dispose;
    var forward = new THREE.Vector3(), tmpV = new THREE.Vector3(), planeP = { x: 0, y: 0, z: 0 };
    function own(resource) { resources.add(resource); return resource; }
    // Procedural textures: their canvases are repainted with token colours in theme()
    function texture(kind) {
      var cv = document.createElement("canvas"); cv.width = cv.height = 128;
      if (!cv.getContext("2d")) throw new Error("Procedural texture canvas unavailable");
      var map = own(new THREE.CanvasTexture(cv)); map.colorSpace = THREE.SRGBColorSpace;
      textures.push({ kind: kind, canvas: cv, map: map });
      return map;
    }
    function paintTexture(entry, t) {
      var c = entry.canvas.getContext("2d");
      c.clearRect(0, 0, 128, 128);
      if (entry.kind === "glow") {
        var glow = c.createRadialGradient(64, 64, 0, 64, 64, 64);
        glow.addColorStop(0, hexColour(t.light));
        glow.addColorStop(0.17, hexColour(mixColour(t.accent, t.light, 0.6)));
        glow.addColorStop(0.42, hexColour(t.accent));
        glow.addColorStop(1, rgbaColour(t.accent, 0));
        c.fillStyle = glow; c.fillRect(0, 0, 128, 128);
      } else {
        c.fillStyle = hexColour(t.light); c.beginPath();   // light end: the star material tints it
        if (entry.kind === "round") c.arc(64, 64, 18, 0, Math.PI * 2);
        else {
          c.moveTo(64, 3); c.quadraticCurveTo(70, 57, 125, 64);
          c.quadraticCurveTo(70, 71, 64, 125); c.quadraticCurveTo(58, 71, 3, 64);
          c.quadraticCurveTo(58, 57, 64, 3);
        }
        c.fill();
      }
      entry.map.needsUpdate = true;
    }
    var sun = new THREE.Group(); scene.add(sun);
    var sunMaterial = own(new THREE.MeshStandardMaterial({ emissiveIntensity: 1.2 }));
    sun.add(new THREE.Mesh(own(new THREE.SphereGeometry(0.78, 32, 24)), sunMaterial));
    var corona = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: texture("glow"), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })));
    corona.scale.set(6, 6, 1); sun.add(corona);
    var stars = new THREE.Group(); scene.add(stars);
    var random = rng(731);
    ["sparkle", "round"].forEach(function (kind, layer) {
      var points = [];
      for (var s = 0; s < (layer ? 55 : 100); s++) points.push((random() - 0.4) * 70, (random() - 0.5) * 65, -12 - random() * 38);
      var geometry = own(new THREE.BufferGeometry());
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      var mat = own(new THREE.PointsMaterial({ size: layer ? 0.27 : 0.43, map: texture(kind), transparent: true, opacity: layer ? 0.5 : 0.8, depthWrite: false, sizeAttenuation: true }));
      stars.add(new THREE.Points(geometry, mat));
    });
    var fog = new THREE.Fog(undefined, 38, 145);
    scene.fog = fog;

    // ---- Orbit rings: one plane, one ring per resting slot, evenly spaced ----
    var ringPlane = new THREE.Group(); scene.add(ringPlane);
    var RING_SEGMENTS = 160;
    function buildRings(count) {
      rings.forEach(function (line) { ringPlane.remove(line); });
      ringResources.forEach(function (resource) { resource.dispose(); });
      rings = []; ringResources = [];
      for (var k = 0; k < count; k++) {
        var vertices = [], colours = [];
        for (var v = 0; v <= RING_SEGMENTS; v++) {
          var a = v / RING_SEGMENTS * Math.PI * 2;
          vertices.push(Math.cos(a), 0, Math.sin(a)); colours.push(1, 1, 1);
        }
        var geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
        geometry.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
        var material = new THREE.LineBasicMaterial({ vertexColors: true });
        ringResources.push(geometry, material);
        var line = new THREE.Line(geometry, material);
        line.userData.k = k;
        ringPlane.add(line); rings.push(line);
      }
      if (tokens) colourRings();
    }
    // Thin opaque lines, faded towards --bg by depth (the back of each ring is fainter) and
    // a little with distance from the sun; the selected planet's ring carries the accent
    var ringA = new THREE.Color(), ringB = new THREE.Color(), ringC = new THREE.Color();
    function colourRings() {
      var bgC = ringB.set(hexColour(tokens.bg)).clone();
      rings.forEach(function (line) {
        var k = line.userData.k, attr = line.geometry.getAttribute("color");
        var base = k === 0 ? mixColour(tokens.accent, tokens.bg, dark ? 0.62 : 0.7) : mixColour(tokens.ink2, tokens.bg, dark ? 0.5 : 0.42);
        ringA.set(hexColour(base));
        for (var v = 0; v <= RING_SEGMENTS; v++) {
          var back = (1 - Math.sin(v / RING_SEGMENTS * Math.PI * 2)) / 2;   // 0 front .. 1 back
          var fade = clamp(0.1 + 0.62 * back + 0.035 * k, 0, 0.88);
          ringC.copy(ringA).lerp(bgC, fade);
          attr.setXYZ(v, ringC.r, ringC.g, ringC.b);
        }
        attr.needsUpdate = true;
      });
    }

    // ---- Atmosphere: a fresnel rim-glow shell for models that declare one ----
    var shellGeometry = own(new THREE.SphereGeometry(1, 32, 20));
    var SHELL = 1.22;                                       // shell radius, times the planet's radius
    var SHELL_VERT = [
      "varying vec3 vN;", "varying vec3 vV;",
      "void main() {",
      "  vec4 mv = modelViewMatrix * vec4(position, 1.0);",
      "  vN = normalize(normalMatrix * normal);",
      "  vV = normalize(-mv.xyz);",
      "  gl_Position = projectionMatrix * mv;",
      "}"].join("\n");
    // Back faces only: strongest just outside the planet's limb, fading to nothing at the shell's edge
    var SHELL_FRAG = [
      "uniform vec3 uColor;", "uniform float uStrength;", "uniform float uEdge;",
      "varying vec3 vN;", "varying vec3 vV;",
      "void main() {",
      "  float d = clamp(-dot(normalize(vN), normalize(vV)) / uEdge, 0.0, 1.0);",
      "  gl_FragColor = vec4(uColor, pow(d, 1.6) * uStrength);",
      "  #include <colorspace_fragment>",
      "}"].join("\n");
    function makeShell(model, fit) {
      var material = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(model.atmosphere.color) },
          uStrength: { value: model.atmosphere.strength * (dark ? 0.85 : 0.55) },
          uEdge: { value: Math.sqrt(1 - 1 / (SHELL * SHELL)) }
        },
        vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG,
        side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
        // additive glows on the dark sky; on the pale sky an additive glow would vanish, so it tints
        blending: dark ? THREE.AdditiveBlending : THREE.NormalBlending
      });
      var shell = new THREE.Mesh(shellGeometry, material);
      shell.scale.setScalar(model.radius * fit * SHELL);
      return shell;
    }

    // ---- Built-in models (also the fallback for any module model that fails) ----
    // Each view id has a silhouette/detail independent of colour, all real geometry lit
    // by the sun. Same contract as a module model; fits inside a unit sphere.
    var BUILTIN_TILT = [0.41, 0.12, 0.47, 0.3, 0.46, 0.05, 0.4, 0.21];
    var BUILTIN_SPIN = [0.32, 0.2, 0.42, 0.26, 0.36, 0.48, 0.18, 0.3];
    function builtinModel(item, index, t) {
      var id = PLANETS[item.id] || index % 8 + 1, made = [];
      var colours = planetColours(t), base = colours[(id - 1) % colours.length];
      var soft = mixColour(t.surface, t.accent, 0.85);       // surface end, a breath of accent
      var hard = mixColour(t.ink, t.accent, 0.8);            // ink end, a breath of accent
      var first = contrastOf(soft, base) >= contrastOf(hard, base) ? soft : hard;
      function material(colour, flat) {
        var m = new THREE.MeshStandardMaterial({ color: hexColour(colour), roughness: 0.86, metalness: 0, flatShading: !!flat });
        made.push(m); return m;
      }
      function mesh(geometry, mat, parent) { made.push(geometry); var o = new THREE.Mesh(geometry, mat); parent.add(o); return o; }
      var mats = {
        base: material(base, id === 8), pale: material(first),
        dark: material(first === soft ? hard : soft), rim: material(mixColour(t.ink, t.accent, 0.65))
      };
      var group = new THREE.Group(), inner = new THREE.Group();
      inner.scale.setScalar(0.92);                             // the broad ring reaches 1.08: fit the unit sphere
      group.add(inner);
      mesh(id === 8 ? new THREE.IcosahedronGeometry(0.57, 0) : new THREE.SphereGeometry(0.55, 28, 20), mats.base, inner);
      if (id === 1) { // Raised polar ice cap and two continental shelves.
        var cap = mesh(new THREE.SphereGeometry(0.558, 24, 12, 0, Math.PI * 2, 0, 0.58), material(t.light), inner);
        cap.rotation.z = -0.3;
        for (var c = 0; c < 2; c++) {
          var continent = mesh(new THREE.SphereGeometry(0.2, 12, 8), mats.pale, inner);
          continent.scale.set(1, 0.6, 0.3); continent.position.set(c ? 0.22 : -0.18, c ? -0.18 : 0.07, 0.49);
        }
      } else if (id === 2) { // Three raised crater rims on a rocky body.
        [[-0.18, 0.19], [0.2, -0.08], [-0.12, -0.25]].forEach(function (p) {
          var crater = mesh(new THREE.TorusGeometry(0.11, 0.032, 6, 18), mats.pale, inner);
          crater.position.set(p[0], p[1], Math.sqrt(0.55 * 0.55 - p[0] * p[0] - p[1] * p[1]));
          crater.lookAt(crater.position.clone().multiplyScalar(2));
        });
      } else if (id === 3) { // Geometric equatorial bands on a gas giant.
        [-0.28, -0.09, 0.15, 0.31].forEach(function (y, band) {
          var belt = mesh(new THREE.TorusGeometry(Math.sqrt(0.55 * 0.55 - y * y), 0.035, 6, 40), band % 2 ? mats.dark : mats.pale, inner);
          belt.rotation.x = Math.PI / 2; belt.position.y = y;
        });
      } else if (id === 4) { // Two orbiting moons with different sizes.
        [-1, 1].forEach(function (side) {
          var moon = mesh(new THREE.SphereGeometry(side < 0 ? 0.14 : 0.1, 12, 8), mats.rim, inner);
          moon.position.set(side * 0.84, side * 0.25, 0.15);
        });
      } else if (id === 5) { // Broad inclined ring, with a second rim.
        [0.82, 1.02].forEach(function (r) {
          var ring = mesh(new THREE.TorusGeometry(r, 0.055, 6, 56), mats.rim, inner);
          ring.rotation.set(1.13, 0.2, -0.32);
        });
      } else if (id === 6) { // Oblate giant with a raised oval storm.
        inner.scale.y *= 0.84;
        var storm = mesh(new THREE.SphereGeometry(0.16, 16, 10), material(mixColour(t.ink, t.accent, 0.5)), inner);
        storm.scale.set(1.5, 0.65, 0.35); storm.position.set(0.13, -0.08, 0.53);
      } else if (id === 7) { // Three bright meridian ribs on a dark world.
        for (var rib = 0; rib < 3; rib++) {
          var meridian = mesh(new THREE.TorusGeometry(0.565, 0.025, 5, 40), mats.pale, inner);
          meridian.rotation.y = rib * Math.PI / 3;
        }
      }
      return {
        raw: null, group: group, radius: 0.52, tilt: BUILTIN_TILT[id - 1], spin: BUILTIN_SPIN[id - 1], update: null,
        atmosphere: id === 1 ? { color: hexColour(mixColour(t.accent, t.light, 0.45)), strength: 0.6 } : null,
        dispose: function () { made.forEach(function (resource) { resource.dispose(); }); made = []; }
      };
    }

    // ---- Bodies: holder (position, scale) > tilt > spinner > model.group ----
    function modelCtx() {
      return {
        palette: { accent: hexColour(tokens.accent), accent2: hexColour(tokens.accent2), ink: hexColour(tokens.ink),
                   surface: hexColour(tokens.surface), bg: hexColour(tokens.bg) },
        theme: dark ? "dark" : "light", quality: QUALITY, reducedMotion: reduce.matches || !FX, rng: rng
      };
    }
    function attachModel(body, builtinOnly) {
      var id = body.item.id, model = null, build = modelMap && Object.prototype.hasOwnProperty.call(modelMap, id) ? modelMap[id] : null;
      if (!builtinOnly) {
        if (build) {
          var raw = null;
          try {
            raw = build(THREE, modelCtx());
            model = validModel(raw);
            if (!model) warnModel(id, "build() returned an object without a valid group or dispose()");
          } catch (error) { warnModel(id, "build() threw (" + (error && error.message || error) + ")"); }
          if (!model && raw && typeof raw.dispose === "function") { try { raw.dispose(); } catch (e) { /* already failing */ } }
        } else warnModel(id, "no build() for this view in planets-a.js or planets-b.js");
      }
      body.module = !!model;
      if (!model) model = builtinModel(body.item, body.index, tokens);
      body.model = model;
      // The layout assumes the unit sphere: a model that reaches further is scaled down to fit
      var reach = extentOf(model.group), fit = reach > 1 ? 1 / reach : 1;
      body.tilt.rotation.z = model.tilt;
      body.spinner.rotation.y = 0;
      body.spinner.scale.setScalar(fit);
      body.spinner.add(model.group);
      if (model.atmosphere) { body.shell = makeShell(model, fit); body.holder.add(body.shell); }
    }
    // Furthest transformed vertex from the origin (exact; a bounding box would overestimate)
    var reachV = new THREE.Vector3(), reachM = new THREE.Matrix4();
    function extentOf(group) {
      var max = 0;
      try {
        group.updateMatrixWorld(true);             // detached here: world = the group's own transform
        group.traverse(function (o) {
          var position = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
          if (!position || !(o.isMesh || o.isLine || o.isPoints)) return;
          if (o.isInstancedMesh) {
            if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
            var sphere = o.geometry.boundingSphere;
            for (var i = 0; i < o.count; i++) {
              o.getMatrixAt(i, reachM); reachM.premultiply(o.matrixWorld);
              reachV.copy(sphere.center).applyMatrix4(reachM);
              max = Math.max(max, reachV.length() + sphere.radius * reachM.getMaxScaleOnAxis());
            }
            return;
          }
          for (var k = 0; k < position.count; k++) {
            max = Math.max(max, reachV.fromBufferAttribute(position, k).applyMatrix4(o.matrixWorld).length());
          }
        });
      } catch (error) { return 1; }
      return isFinite(max) && max > 0 ? max : 1;
    }
    function detachModel(body) {
      if (body.shell) { body.holder.remove(body.shell); body.shell.material.dispose(); body.shell = null; }
      if (!body.model) return;
      body.spinner.remove(body.model.group);
      try { body.model.dispose.call(body.model.raw || body.model); } catch (error) { /* the model is going anyway */ }
      body.model = null;
    }
    function makeBody(item, index) {
      var body = {
        item: item, index: index, module: false, model: null, shell: null,
        holder: new THREE.Group(), tilt: new THREE.Group(), spinner: new THREE.Group(),
        hover: 0, hoverTarget: 0, depthZ: 0, size: 0,
        state: { selected: 0, hover: 0, depth: 0, reducedMotion: false }
      };
      body.holder.add(body.tilt); body.tilt.add(body.spinner); scene.add(body.holder);
      attachModel(body, false);
      return body;
    }
    function clearBodies() {
      bodies.forEach(function (body) { detachModel(body); scene.remove(body.holder); });
      bodies = [];
    }
    function themeKey() { return (dark ? "dark|" : "light|") + [tokens.accent, tokens.accent2, tokens.ink, tokens.surface, tokens.bg].map(hexColour).join(","); }
    function setItems(items) {
      clearBodies();
      bodies = items.map(makeBody);
      modelsKey = themeKey();
      buildRings(items.length);
      layoutKey = ""; relayout();
    }

    // ---- Layout: solved from the column size and the label sizes, cached ----
    function relayout() {
      if (!bodies.length || !width || !height) return;
      var solve = solveLayoutCached(width, height, bodies.length, measureLabels(nav, bodies.map(function (b) { return b.item; })));
      var key = solve.key;
      if (key === layoutKey && layout) return;
      layoutKey = key;
      layout = solve.L;
      ringPlane.rotation.x = layout.tilt;
      rings.forEach(function (line) { line.scale.setScalar(layout.R0 + line.userData.k * layout.dR); });
      sun.scale.setScalar(layout.sunPx / layout.P0 / 0.78);
      applyLight();
    }
    // Soft falloff (LIGHT_DECAY), calibrated so the selected planet's ring (the inner one) gets
    // lightE: no clipping on its lit side; the outermost ring still gets about 70% of that
    function applyLight() {
      light.intensity = lightE * Math.pow(layout ? layout.R0 : 4, LIGHT_DECAY);
    }
    function resize() {
      width = nav.clientWidth; height = nav.clientHeight;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(1500000 / Math.max(1, width * height))));
      renderer.setSize(width, height, false);
      camera.aspect = width / Math.max(1, height);
      // Camera target is offset so the sun projects near the left edge (cameraModel() mirrors this).
      var halfWidth = 32 * Math.tan(12 * Math.PI / 180) * camera.aspect;
      cameraOffset = halfWidth * 0.88;
      camera.position.set(cameraOffset, Math.sin(el) * 32, Math.cos(el) * 32);
      camera.lookAt(cameraOffset, 0, 0); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      camera.getWorldDirection(forward);
      relayout();
    }
    // Every colour in the scene, from the current theme tokens. Models are rebuilt only
    // when the palette or theme actually changed (setItems + theme() run back to back).
    function theme() {
      var t = readTokens(nav);
      tokens = t; dark = document.documentElement.getAttribute("data-theme") === "dark";
      var bg = hexColour(t.bg), lightEnd = hexColour(t.light);
      renderer.setClearColor(bg); fog.color.set(bg);
      ambient.color.set(lightEnd); light.color.set(lightEnd);
      // Dark: a clear lit side, soft terminator, night side held up by a little fill and the rim.
      // Light: more fill so planets never go muddy against the pale sky.
      ambient.intensity = dark ? 0.32 : 1.25;
      lightE = Math.PI * (dark ? 1 : 0.85);
      applyLight();
      rimLight.color.set(hexColour(mixColour(t.light, t.accent, 0.8)));
      rimLight.intensity = dark ? 0.85 : 0.3;
      sunMaterial.color.set(hexColour(t.accent));
      sunMaterial.emissive.set(hexColour(mixColour(t.light, t.accent, 0.6)));
      stars.children.forEach(function (points) { points.material.color.set(hexColour(t.ink)); points.material.opacity = dark ? 0.8 : 0.4; });
      colourRings();
      textures.forEach(function (entry) { paintTexture(entry, t); });
      var key = themeKey();
      if (key !== modelsKey) {
        modelsKey = key;
        bodies.forEach(function (body) { detachModel(body); attachModel(body, false); });
      }
    }
    // A module model that throws while running is swapped for the built-in one
    function demote(body, error) {
      warnModel(body.item.id, "update() threw (" + (error && error.message || error) + ")");
      detachModel(body);
      attachModel(body, true);
    }
    function setHover(index) {
      bodies.forEach(function (body, i) { body.hoverTarget = i === index ? 1 : 0; });
    }
    function animating() {
      for (var i = 0; i < bodies.length; i++) if (Math.abs(bodies[i].hoverTarget - bodies[i].hover) > 0.002) return true;
      return false;
    }
    function draw(position, drift, options) {
      if (disposed || !bodies.length || !layout) return;
      var now = performance.now(), dt = lastT ? clamp((now - lastT) / 1000, 0, 0.1) : 0;
      lastT = now;
      var still = reduce.matches || !FX;
      if (!still) clock = (clock + dt) % 3600;
      camera.position.x = cameraOffset + (reduce.matches ? 0 : Math.sin(drift * 0.025) * 0.035);
      camera.lookAt(cameraOffset, 0, 0); camera.updateMatrixWorld(); camera.getWorldDirection(forward);
      var count = bodies.length;
      var L = layout, base = L.basePx / L.P0, zMin = Infinity, zMax = -Infinity, i, body;
      var ease = still ? 1 : 1 - Math.exp(-dt / 0.12);
      for (i = 0; i < count; i++) {
        body = bodies[i];
        orbitPoint(i, position, count, L, planeP);
        body.holder.position.set(planeP.x, planeP.y, planeP.z);
        var selected = smooth(Math.max(0, 1 - Math.abs(position - i)));
        body.hover += (body.hoverTarget - body.hover) * ease;
        if (Math.abs(body.hoverTarget - body.hover) < 0.002) body.hover = body.hoverTarget;
        body.state.selected = selected;
        body.size = base * (1 + LAYOUT.activeBoost * selected + LAYOUT.hoverBoost * body.hover);
        body.holder.scale.setScalar(body.size);
        if (!still) body.spinner.rotation.y = (body.spinner.rotation.y + body.model.spin * dt) % (Math.PI * 2);
        body.depthZ = -tmpV.copy(body.holder.position).applyMatrix4(camera.matrixWorldInverse).z;
        zMin = Math.min(zMin, body.depthZ); zMax = Math.max(zMax, body.depthZ);
      }
      var tanHalf = Math.tan(12 * Math.PI / 180);
      for (i = 0; i < count; i++) {
        body = bodies[i];
        var st = body.state;
        st.hover = body.hover;
        st.depth = zMax > zMin ? (zMax - body.depthZ) / (zMax - zMin) : 1;   // 1 = nearest the camera
        st.reducedMotion = still;
        if (body.model.update) {
          try { body.model.update.call(body.model.raw, dt, clock, st); } catch (error) { if (body.module) demote(body, error); }
        }
        // The real <button> follows the planet on screen
        var screen = tmpV.copy(body.holder.position).project(camera), li = options[i];
        var hitSize = clamp(body.size * height / (Math.max(0.1, body.depthZ) * tanHalf), 44, 100);
        li.style.setProperty("--hit-size", hitSize.toFixed(1) + "px");
        li.style.transform = "translate3d(" + ((screen.x + 1) * width / 2).toFixed(2) + "px," + ((1 - screen.y) * height / 2).toFixed(2) + "px,0)";
        li.style.zIndex = String(Math.round(1000 - screen.z * 100));
        li.style.pointerEvents = "";
        li.style.setProperty("--near", st.selected.toFixed(3));
        li.style.setProperty("--label-o", "1");
        li.style.setProperty("--fade", "1");
        li.querySelector("button").tabIndex = 0;
      }
      // Parallax moves the sky independently; rest positions stay click-stable.
      stars.rotation.y = reduce.matches ? 0 : Math.sin(drift * 0.025) * 0.035 + position * 0.015;
      stars.rotation.x = reduce.matches ? 0 : Math.sin(drift * 0.018) * 0.012;
      renderer.render(scene, camera);
      frames++;
    }
    function lost(event) { event.preventDefault(); onLost(); }
    canvas.addEventListener("webglcontextlost", lost);
    function dispose() {
      if (disposed) return; disposed = true;
      canvas.removeEventListener("webglcontextlost", lost);
      clearBodies();
      ringResources.forEach(function (resource) { resource.dispose(); }); ringResources = []; rings = [];
      resources.forEach(function (resource) { resource.dispose(); }); resources.clear();
      scene.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    }
    resize(); theme();
    return { setItems: setItems, resize: resize, theme: theme, draw: draw, dispose: dispose,
             hover: setHover, animating: animating, rendered: function () { return frames; } };
    } catch (error) { if (cleanup) cleanup(); throw error; }
  }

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
    var solar = null, three = null, modelMap = null, alive = true, failed3D = false;
    var removers = [], observers = [];
    function listen(element, type, fn, options) {
      element.addEventListener(type, fn, options);
      removers.push(function () { element.removeEventListener(type, fn, options); });
    }
    function use3D() { return solar && !narrow.matches && window.innerHeight > 540; }

    /* ---------- Which renderer shows: pending -> 3d, or pending -> 2d ----------
       "pending": the 3D layout is possible but no 3D frame exists yet. Neither renderer
         shows: a light CSS placeholder (sun glow, faint rings) sized from the same layout
         as the scene, and the real buttons positioned from that layout (labels hidden).
       "3d": the scene rendered a frame and two animation frames passed; the canvas
         cross-fades in over the placeholder.
       "2d": 3D failed (import, WebGL, scene error, context loss, or no frame within
         SAFETY_MS), ?wheel=2d, or the phone / short layout where 3D never applies. */
    var renderer = "", revealed = false, safetyTimer = 0, safetyDue = false;
    function eligible3D() { return WHEEL_MODE === "3d" && !failed3D && !narrow.matches && window.innerHeight > 540; }
    function syncRenderer() {
      var next = !eligible3D() ? "2d" : solar && revealed ? "3d" : "pending";
      if (next === renderer) return;
      renderer = next;
      nav.dataset.renderer = next;
      clearTimeout(safetyTimer); safetyTimer = 0; safetyDue = false;
      if (next === "pending") safetyTimer = setTimeout(onSafety, SAFETY_MS);
    }
    function onSafety() {
      safetyTimer = 0;
      if (!alive || renderer !== "pending") return;
      if (paused()) { safetyDue = true; return; }   // hidden tab: the clock restarts when it is back
      fallback();
    }
    // The canvas shows only once it holds a frame: wait for one render, then two rAF ticks
    function revealWhenDrawn(scene) {
      var ticks = 0;
      (function check() {
        if (!alive || solar !== scene || revealed) return;
        if (scene.rendered() > 0 && ++ticks >= 2) { revealed = true; syncRenderer(); draw(); return; }
        requestAnimationFrame(check);
      })();
    }
    function fallback() {
      if (solar) solar.dispose();
      solar = null; revealed = false; failed3D = true;
      nav.querySelectorAll(".wheel__scene").forEach(function (cv) { cv.remove(); });
      nav.classList.remove("wheel--3d");
      relayout(); kick();                   // measure() switches to "2d" and starts the 2D renderer
    }
    function load3D() {
      if (paused() || !eligible3D() || solar) return;
      if (!three) {
        if (!threeLoad) threeLoad = import(THREE_URL);
        // Planet modules load after Three.js; loadModels() never rejects (missing files are skipped)
        threeLoad.then(function (module) {
          return loadModels().then(function (map) { if (alive) { three = module; modelMap = map; load3D(); } });
        }, function () { if (alive) fallback(); });
        return;
      }
      try {
        solar = createSolarScene(three, nav, fallback, modelMap || {});
        revealed = false;
        solar.setItems(items); solar.theme();
        nav.classList.add("wheel--3d");
        solar.resize(); solar.draw(pos, drift, opts_);
        revealWhenDrawn(solar);
        kick();
      } catch (error) { fallback(); }
    }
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
      '<div class="wheel__placeholder" aria-hidden="true"><i class="wheel__ph-glow"></i><i class="wheel__ph-sun"></i></div>' +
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
      '<ul class="wheel__list" tabindex="-1" aria-label="Views" aria-describedby="wheel-help"></ul>' +
      '<span class="sr-only" id="wheel-help">Use arrow keys to turn the wheel, Home or End to reach the first or last view, or number keys 1 through 8 to select a view.</span>';
    var dial = nav.querySelector(".wheel__dial");
    var ticks = nav.querySelector(".wheel__ticks");
    var notch = nav.querySelector(".wheel__notch");
    var list = nav.querySelector(".wheel__list");
    var starFar = nav.querySelector(".wheel__stars--far");
    var starNear = nav.querySelector(".wheel__stars--near");
    var comet = nav.querySelector(".wheel__comet");
    var placeholder = nav.querySelector(".wheel__placeholder");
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
        li.dataset.index = String(i);
        li.dataset.p = String(p);
        li.innerHTML = '<button type="button" class="wheel__button">' + planetHtml(p, it.icon) + '<span class="wheel__label"></span></button>';
        var button = li.querySelector("button");
        button.setAttribute("aria-label", it.label);
        if (i < 9) button.setAttribute("aria-keyshortcuts", String(i + 1));
        li.querySelector(".wheel__label").textContent = it.label;
        list.appendChild(li);
        return li;
      });
      target = clamp(Math.round(target), 0, Math.max(0, n - 1));
      pos = clamp(pos, 0, Math.max(0, n - 1));
      if (solar) {
        try { solar.setItems(items); solar.theme(); } catch (error) { fallback(); }
      }
      measure();
      select(Math.round(target));
      draw();
    }

    function select(i) {
      opts_.forEach(function (li, k) {
        li.classList.toggle("is-selected", k === i);
        var button = li.querySelector("button");
        if (k === i) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      });
    }
    function focusSelected() {
      var li = opts_[Math.round(target)] || opts_[0];
      if (li) li.querySelector("button").focus({ preventScroll: true });
    }

    // ---- Geometry ----
    function measure() {
      geo.horizontal = narrow.matches;
      geo.step = geo.horizontal ? T.arcStepDeg : T.stepDeg;
      if (solar && (narrow.matches || window.innerHeight <= 540)) {
        solar.dispose(); solar = null; revealed = false;
        nav.querySelectorAll(".wheel__scene").forEach(function (cv) { cv.remove(); });
      }
      syncRenderer();
      nav.classList.toggle("wheel--arc", geo.horizontal);
      nav.classList.toggle("wheel--3d", renderer !== "2d");   // pending already has the scene's column
      if (solar) solar.resize();
      else if (renderer === "pending") layoutPending();
      var rect = dial.getBoundingClientRect();
      var navRect = nav.getBoundingClientRect();
      geo.r = rect.width / 2;
      // Centre of the circle (the sun), relative to the nav box
      geo.cx = rect.left - navRect.left + rect.width / 2;
      geo.cy = rect.top - navRect.top + rect.height / 2;
      geo.ir = geo.r * (geo.horizontal ? T.arcItemRadius : T.itemRadius);
      comet.style.width = clamp(geo.r * 0.3, 56, 120).toFixed(0) + "px";
      comet.style.marginLeft = "-" + comet.style.width;
      if (renderer === "2d") paintStars();  // the 2D renderer starts only when it is the one shown
    }

    // ---- Pending: the scene's own layout, without Three.js ----
    var pending = { key: "", L: null, p: { x: 0, y: 0, z: 0 } };
    function layoutPending() {
      var W = nav.clientWidth, H = nav.clientHeight;
      if (!W || !H || !n) return;
      var solve = solveLayoutCached(W, H, n, measureLabels(nav, items));
      if (solve.key === pending.key) return;
      pending.key = solve.key; pending.L = solve.L;
      // Placeholder sized like the scene: sun and corona where the 3D sun will be, one faint
      // ellipse per orbit ring (its projected outline)
      var L = solve.L, cm = L.cam, sun = cm.project(0, 0, 0), p = pending.p;
      placeholder.style.setProperty("--ph-x", sun.X.toFixed(1) + "px");
      placeholder.style.setProperty("--ph-y", sun.Y.toFixed(1) + "px");
      placeholder.style.setProperty("--ph-r", L.sunPx.toFixed(1) + "px");
      placeholder.querySelectorAll(".wheel__ph-ring").forEach(function (ring) { ring.remove(); });
      for (var k = 0; k < n; k++) {
        var r = L.R0 + k * L.dR, box = [Infinity, Infinity, -Infinity, -Infinity];
        for (var a = 0; a < 4; a++) {
          planePoint(r, a * Math.PI / 2, L.tilt, p);
          var q = cm.project(p.x, p.y, p.z);
          box[0] = Math.min(box[0], q.X); box[1] = Math.min(box[1], q.Y);
          box[2] = Math.max(box[2], q.X); box[3] = Math.max(box[3], q.Y);
        }
        var ring = document.createElement("i");
        ring.className = "wheel__ph-ring" + (k === 0 ? " wheel__ph-ring--main" : "");
        ring.style.cssText = "left:" + box[0].toFixed(1) + "px;top:" + box[1].toFixed(1) + "px;width:" +
          (box[2] - box[0]).toFixed(1) + "px;height:" + (box[3] - box[1]).toFixed(1) + "px";
        placeholder.appendChild(ring);
      }
    }
    // The real buttons sit where the 3D planets will appear, so focus and clicks work now
    function drawPending() {
      var L = pending.L;
      if (!L) return;
      var tanHalf = Math.tan(12 * Math.PI / 180), p = pending.p, H = nav.clientHeight;
      for (var i = 0; i < n; i++) {
        orbitPoint(i, pos, n, L, p);
        var q = L.cam.project(p.x, p.y, p.z), li = opts_[i];
        var selected = smooth(Math.max(0, 1 - Math.abs(pos - i)));
        var size = L.basePx / L.P0 * (1 + LAYOUT.activeBoost * selected);
        var hitSize = clamp(size * H / (Math.max(0.1, q.z) * tanHalf), 44, 100);
        li.style.setProperty("--hit-size", hitSize.toFixed(1) + "px");
        li.style.transform = "translate3d(" + q.X.toFixed(2) + "px," + q.Y.toFixed(2) + "px,0)";
        li.style.zIndex = String(Math.round(1000 - q.z * 10));
        li.style.pointerEvents = "";
        li.style.setProperty("--near", selected.toFixed(3));
        li.querySelector("button").tabIndex = 0;
      }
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
    var paintedTheme = document.documentElement.getAttribute("data-theme");
    function repaintTheme() {
      var theme = document.documentElement.getAttribute("data-theme");
      if (theme === paintedTheme) return;
      paintedTheme = theme;
      starKey = "";
      if (renderer === "2d") paintStars();
      if (solar) { try { solar.theme(); } catch (error) { fallback(); } }
      draw();
    }
    // Synchronous: theme.js fires this inside its snapshot update callback.
    listen(document, "orbix:theme", repaintTheme);
    if (window.MutationObserver) {
      var themeObserver = new MutationObserver(repaintTheme);
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      observers.push(themeObserver);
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
      if (use3D()) {
        try { solar.draw(pos, drift, opts_); } catch (error) { fallback(); }
        return;
      }
      if (renderer === "pending") { drawPending(); return; }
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
        li.style.zIndex = "";                       // clear the 3D layer's stacking after a fallback
        li.querySelector("button").tabIndex = fade < 0.02 ? -1 : 0;
      }
    }

    // ---- The one shared loop: spring + ambience ----
    var lastAmb = 0;
    function paused() { return !alive || busy || document.hidden; }
    function ambienceOn() { return FX && !reduce.matches && !paused() && n > 0 && (renderer === "2d" || !!use3D()); }

    function frame(now) {
      raf = 0;
      if (paused()) { last = 0; return; }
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
      // Hover / select easing of the 3D planets runs at full rate until it settles
      var easing = !!(use3D() && solar.animating());
      if (easing && !moving) draw();
      var ambient = tickAmbience(now, moving || easing);
      if (!ambient && !easing && !(free || Math.abs(target - pos) >= 0.0015 || Math.abs(vel) >= 0.01)) {
        last = 0;
        return;
      }
      raf = requestAnimationFrame(frame);
    }
    function kick() { if (!raf && !paused()) { last = 0; raf = requestAnimationFrame(frame); } }

    // Drift and comet, throttled; returns true while the loop must keep running
    var cometAt = 0, cometRun = null;
    function tickAmbience(now, alreadyDrawn) {
      if (!ambienceOn()) return false;
      if (lastAmb && now - lastAmb < 1000 / (use3D() ? T.sceneFps : T.ambientFps) - 2) return true;
      var dtA = lastAmb ? Math.min(0.1, (now - lastAmb) / 1000) : 0;
      lastAmb = now;
      drift = (drift + dtA) % 3600;
      if (use3D()) { if (!alreadyDrawn) draw(); }
      else if (renderer === "2d") { applyStars(); stepComet(now); }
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
      if (p) {
        clearTimeout(wheelTimer);
        // A paused gesture cannot retain pointer capture or free-running state.
        if (drag) {
          try { nav.releasePointerCapture(drag.id); } catch (e) {}
          drag = null;
        }
        free = false;
        target = clamp(Math.round(target), 0, Math.max(0, n - 1));
        if (raf) cancelAnimationFrame(raf);
        raf = 0; last = 0;
        if (cometRun) endComet();
        lastAmb = 0;
      }
      else {
        lastAmb = 0;
        cometAt = Math.max(cometAt, performance.now() + 3000);
        if (safetyDue && renderer === "pending") { safetyDue = false; safetyTimer = setTimeout(onSafety, SAFETY_MS); }
        if (!reduce.matches || pos !== target) kick();
        load3D();
      }
    }
    listen(document, "visibilitychange", setPaused);
    listen(document, "orbix:vt-start", function () { busy = true; setPaused(); });
    listen(document, "orbix:vt-end", function () { busy = false; repaintTheme(); setPaused(); });
    var onReduce = function () {
      starKey = "";
      if (reduce.matches) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0; last = 0; free = false; vel = 0; pos = target;
        endComet(); select(Math.round(target)); settle();
      }
      draw();
      if (!reduce.matches) kick();
    };
    if (reduce.addEventListener) listen(reduce, "change", onReduce);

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
    listen(nav, "pointerdown", function (e) {
      if (e.button !== 0 || !n || busy) return;
      clearTimeout(wheelTimer);
      suppressClick = false;
      var opt = e.target.closest && e.target.closest(".wheel__opt");
      if (opt) opt.querySelector("button").focus({ preventScroll: true });
      else focusSelected();
      drag = { id: e.pointerId, angle: angleOf(e), x: e.clientX, y: e.clientY, moved: false, rawPos: pos,
               opt: opt, t: performance.now(), samples: [] };
      try { nav.setPointerCapture(e.pointerId); } catch (err) {}
      free = true; vel = 0;
    });
    listen(nav, "pointermove", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.moved = true;
      var a = angleOf(e);
      var d = a - drag.angle;
      if (d > 180) d -= 360; else if (d < -180) d += 360;
      drag.angle = a;
      var flat = renderer !== "2d";          // 3D or pending: the scene's layout, dragged in screen space
      var delta = flat ? ((e.clientX - drag.x) - (e.clientY - drag.y)) / 90 : -d / geo.step;
      if (flat) { drag.x = e.clientX; drag.y = e.clientY; }
      if (reduce.matches) {
        drag.rawPos += delta;
        return;                              // snap once on release; no orbit travel
      }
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
      suppressClick = true;
      if (reduce.matches) { aim(Math.round(clamp(d.rawPos, 0, n - 1))); return; }
      var s = d.samples;
      if (s.length > 1) {
        var span = (s[s.length - 1].t - s[0].t) / 1000;
        vel = span > 0 ? (s[s.length - 1].p - s[0].p) / span : 0;
      }
      aim(Math.round(clamp(pos + vel * T.throwFactor, 0, n - 1)));
    }
    listen(nav, "pointerup", endDrag);
    listen(nav, "pointercancel", endDrag);
    // Real buttons support pointer, keyboard and assistive activation alike.
    listen(list, "click", function (e) {
      var option = e.target.closest && e.target.closest(".wheel__opt");
      if (option && (e.detail === 0 || !suppressClick)) pickNow(Number(option.dataset.index), "wheel");
    });

    // ---- Hover: the 3D planet under the pointer eases up in size ----
    function hoverAt(el) {
      var opt = el && el.closest && el.closest(".wheel__opt");
      if (solar) { solar.hover(opt ? Number(opt.dataset.index) : -1); kick(); }
    }
    listen(list, "pointerover", function (e) { hoverAt(e.target); });
    listen(list, "pointerout", function (e) { hoverAt(e.relatedTarget); });

    // ---- Mouse wheel: only while the pointer is over the dial ----
    var wheelTimer = 0, reducedTravel = 0, suppressClick = false;
    listen(nav, "wheel", function (e) {
      if (!n || e.ctrlKey || busy) return;       // let pinch-zoom through
      e.preventDefault();
      var delta = geo.horizontal && Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (e.deltaMode === 1) delta *= 32;         // lines to pixels
      if (reduce.matches && e.deltaMode === 0 && Math.abs(delta) < 50) {
        // Accumulate fine trackpad deltas without animating between detents.
        clearTimeout(wheelTimer);
        reducedTravel += delta;
        if (Math.abs(reducedTravel) >= 50) {
          aim(Math.round(target) + (reducedTravel > 0 ? 1 : -1));
          reducedTravel = 0;
        }
        wheelTimer = setTimeout(function () {
          if (Math.abs(reducedTravel) >= 8) aim(Math.round(target) + (reducedTravel > 0 ? 1 : -1));
          reducedTravel = 0;
        }, T.wheelSnapMs);
        return;
      }
      // A mouse notch (big, discrete) moves exactly one detent
      if (!delta) return;
      if (reduce.matches || e.deltaMode !== 0 || Math.abs(delta) >= 50) {
        clearTimeout(wheelTimer);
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

    // ---- Keyboard on the real, projected navigation buttons ----
    listen(list, "keydown", function (e) {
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
      focusSelected();
    });

    // Keyboard and clicks commit at once; the dial catches up with a quick spring
    function pickNow(i, source) {
      clearTimeout(wheelTimer);
      free = false;
      i = clamp(i, 0, n - 1);
      if (i === committed && i === Math.round(target)) return;
      committed = i;
      target = i;
      select(i);
      if (reduce.matches) { pos = i; vel = 0; draw(); } else kick();
      onPick(i, source);
    }

    // ---- Resize / orientation ----
    function relayout() { if (alive) { measure(); draw(); load3D(); } }
    listen(window, "resize", relayout, { passive: true });
    if (narrow.addEventListener) listen(narrow, "change", relayout);
    if (window.ResizeObserver) {
      var sizeObserver = new ResizeObserver(relayout);
      sizeObserver.observe(nav); sizeObserver.observe(dial); observers.push(sizeObserver);
    }

    setItems(opts.items || []);
    setPaused();                           // sets the initial class and starts the ambience loop
    load3D();
    // Label widths change when the web fonts arrive: lay the 3D system out again (cached if unchanged)
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { relayout(); });

    return {
      setItems: setItems,
      spinTo: spinTo,
      focus: focusSelected,
      destroy: function () {
        alive = false;
        if (raf) cancelAnimationFrame(raf);
        clearTimeout(wheelTimer); clearTimeout(safetyTimer);
        removers.forEach(function (remove) { remove(); });
        observers.forEach(function (observer) { observer.disconnect(); });
        if (solar) solar.dispose();
        nav.classList.remove("wheel--3d"); nav.textContent = "";
      }
    };
  }

  window.OrbixWheel = { create: create, tunables: T };
})();
