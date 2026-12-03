/* Orbix: decorative 3D backdrop planet (top-right corner).

   A large, semi-transparent copy of the CURRENT view's planet, one quarter visible in the
   top-right corner of the app, moving on an arc in step with the wheel's selection change.
   Classic script (defer); Three.js and the planet models are loaded with dynamic import()
   from the same URLs the wheel uses, so the cached copies are reused.

   DOM (owned by index.html / app.css, never styled here apart from the canvas itself):
     <div id="backdrop-planet" data-active="false"><canvas id="backdrop-planet-canvas"></canvas></div>
   This file only sets data-active ("true" while it renders, "false" otherwise).

   Wheel coupling:
     * window.OrbixWheel.transition {from,to,progress}: FRAME-LOCKED, read every frame.
     * otherwise the "orbix:wheel-change" event {from,to,duration,reducedMotion}: the same
       transition is clocked here over `duration` ms (default window.OrbixWheel.selectDurationMs,
       else 760) with a smoothstep ease-in-out (the wheel's selectMix is a smoothstep too).
     * with neither, the script stays inactive.
   Active only while nav#wheel[data-renderer="3d"] and WebGL works; never throws into the page. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ geometry
  /* Units: 1 = C, the side of the square container. Screen offsets are measured from the
     container's top-right corner (x right, y down), which is also the planet's rest position
     and the optical centre of the camera.
       ARC_R          radius of the big circle, in C
       centre         (-R cos REST, +R sin REST) from the corner: lower left, off screen
       REST_DEG       angle (from the centre, counter-clockwise from +x) of the rest point; the arc
                      passes exactly through the corner there
       ENTER_DEG      planet starts here: beyond the RIGHT edge (even with the atmosphere shell, ~x > 0.6C)
       EXIT_DEG       planet leaves here: beyond the TOP edge (~y < -0.6C)
     A planet is placed by its offset s in degrees from rest: s = -14 (entering) .. 0 (rest) .. +14 (exited). */
  var ARC_R = 4.0;
  var REST_DEG = 45;
  var ENTER_DEG = 31;
  var EXIT_DEG = 59;
  var ENTER_OFF = ENTER_DEG - REST_DEG;       // -14
  var EXIT_OFF = EXIT_DEG - REST_DEG;         //  14
  var D_OVER_C = 1 / 1.25;                    // planet diameter D = C / 1.25
  var FOV = 30;                               // degrees, vertical, of the FULL (2C x 2C) view
  var SUN_X_EXTRA = 3;                        // sun this many C beyond the viewport's left edge
  var SUN_Z_FRAC = 0.35;                      // sun depth towards the camera, fraction of its distance
  var SWAY_DEG = 0.5;                         // idle sway amplitude (<= ~0.86 deg = 7.5% of D with all terms)
  var SPRING_W = 9;                           // critically damped follow, rad/s
  var JUMP_DEG = 2.5;                         // a target step larger than this is absorbed, not shown
  var PROGRESS_W = 14;                        // critically damped follow of the wheel's progress, rad/s
  var PROGRESS_JUMP = 0.4;                    // a progress step larger than this in one frame snaps instead
  var MEASURE_TRIES = 6;                      // frames to wait for a non-zero box after data-active="true"
  var FADE_OUT_MS = 350;                      // app.css fades the box out over 300 ms: keep the last frame that long
  var MAX_PLANETS = 3;                        // entering + exiting + one still leaving after an interruption
  var SHELL = 1.22;                           // atmosphere shell radius, times the planet radius
  var CAP_LINEAR = 0.70;                      // planet surface cap (linear): ~86% white in sRGB
  var SHELL_MAX = 0.78;                       // atmosphere cap (linear): ~89% white
  var FPS_BUSY_GAP = 33, FPS_IDLE_GAP = 100;  // ~30 fps while moving, ~10 fps idle
  var FADE_MS = 200;                          // reduced motion: both planets overlap this long
  var DEFAULT_DURATION = 760;

  var THREE_URL = new URL("/app/vendor/three.module.js", location.href).href;
  var MODEL_URLS = ["/app/js/planets-a.js", "/app/js/planets-b.js"].map(function (p) { return new URL(p, location.href).href; });

  // ------------------------------------------------------------------ small helpers
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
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
  function mixColour(a, b, t) { return [0, 1, 2].map(function (k) { return Math.round(a[k] * t + b[k] * (1 - t)); }); }
  function hexColour(c) { return "#" + c.map(function (v) { return clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"); }).join(""); }
  function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
  function readTokens(el) {                   // same token logic as the wheel; colours only come from CSS
    var css = getComputedStyle(el), out = {};
    function tok(name, fallback) { return parseColour(css.getPropertyValue(name)) || (fallback && out[fallback]); }
    out.ink = tok("--ink") || [128, 128, 128];
    out.bg = tok("--bg", "ink"); out.surface = tok("--surface", "bg"); out.surface2 = tok("--surface-2", "surface");
    out.ink2 = tok("--ink-2", "ink"); out.accent = tok("--accent", "ink");
    out.accent2 = tok("--accent-2") || mixColour(out.accent, out.ink2, 0.5);
    out.light = luma(out.surface) >= luma(out.ink) ? out.surface : out.ink;
    return out;
  }
  function rng(seed) {                        // mulberry32, as the wheel passes it in ctx.rng
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  /* Offset along the arc (degrees from rest) -> world position in C units (y up). */
  function arcPoint(sDeg, out) {
    var t = (REST_DEG + sDeg) * Math.PI / 180, r = REST_DEG * Math.PI / 180;
    out.x = ARC_R * (Math.cos(t) - Math.cos(r));
    out.y = -ARC_R * (Math.sin(r) - Math.sin(t));        // (screen y down is R (sin r - sin t))
    return out;
  }

  // ------------------------------------------------------------------ state
  var container = null, canvas = null, nav = null;
  var THREE = null, modelMap = null, loadPromise = null;
  var renderer = null, camera = null, shellGeometry = null, ro = null, navObserver = null;
  var planets = [];                           // at most MAX_PLANETS
  var cur = null;                             // current view id
  var eventTr = null;                         // fallback clock when the wheel publishes no transition
  var track = null;                           // { obj, from, to, raw, q, qv }: the transition being followed
  var skipObj = null;                         // a transition already running when we started: shown at rest
  var measuring = 0, measureFailed = false, releaseTimer = 0;
  var tokens = null, themeKey = "", dark = false;
  var booted = false, bootWaiting = false, activating = false, active = false;
  var failed = false, ctxLost = false, vt = false;
  var raf = 0, lastNow = 0, lastRender = 0, size = 0;
  var reduceMq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var tmpV = null;

  function reduced() { return !!(reduceMq && reduceMq.matches); }
  function api() { var w = window.OrbixWheel; return w && typeof w === "object" ? w : null; }
  function fail(error) {
    if (!failed) console.warn("[backdrop-planet] disabled: " + (error && error.message || error));
    failed = true;
    try { release(); } catch (e) { /* already failing */ }
  }
  function setActive(on) { if (container) container.setAttribute("data-active", on ? "true" : "false"); }

  // ------------------------------------------------------------------ conditions
  var BOOT_POLL_MS = 100, BOOT_CAP_MS = 20000;
  function overlayVisible(B) { try { return !!B.isVisible(); } catch (e) { return false; } }
  function rendererIs3d() { return !!(nav && nav.getAttribute("data-renderer") === "3d"); }
  function bootOk() {
    if (booted) return true;
    // Never close the loading screen (loader.js decides when the app is ready): wait until the
    // overlay is gone, polling isVisible() every BOOT_POLL_MS, and start anyway after BOOT_CAP_MS.
    var B = window.OrbixBoot;
    if (B && typeof B.isVisible === "function" && overlayVisible(B)) {
      if (!bootWaiting) {
        bootWaiting = true;
        var started = Date.now();
        (function poll() {
          if (overlayVisible(B) && Date.now() - started < BOOT_CAP_MS) { setTimeout(poll, BOOT_POLL_MS); return; }
          bootWaiting = false; booted = true; evaluate();
        })();
      }
      return false;
    }
    booted = true;                            // no overlay: the data-renderer check is the gate
    return true;
  }
  function wheelId() { var w = api(); return w && typeof w.selectedId === "string" && w.selectedId ? w.selectedId : cur; }
  function wanted() { return !failed && !!container && !!wheelId() && rendererIs3d() && bootOk(); }
  function containerShown() {
    if (!container || !container.isConnected) return false;
    if (container.getClientRects().length === 0) return false;
    if (getComputedStyle(container).display === "none") return false;
    return Math.min(container.clientWidth, container.clientHeight) > 0;
  }
  function canRun() { return active && !ctxLost && !document.hidden && !vt && containerShown(); }

  // ------------------------------------------------------------------ models
  function load() {
    if (loadPromise) return loadPromise;
    loadPromise = import(THREE_URL).then(function (module) {
      return Promise.all(MODEL_URLS.map(function (url) {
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
        THREE = module; modelMap = map;
      });
    });
    loadPromise.catch(function () { loadPromise = null; });
    return loadPromise;
  }

  function readTheme() {
    tokens = readTokens(nav || document.body);
    dark = document.documentElement.getAttribute("data-theme") === "dark";
    themeKey = (dark ? "dark|" : "light|") + [tokens.accent, tokens.accent2, tokens.ink, tokens.surface, tokens.bg].map(hexColour).join(",");
  }
  function modelCtx() {
    return {
      palette: { accent: hexColour(tokens.accent), accent2: hexColour(tokens.accent2), ink: hexColour(tokens.ink),
                 surface: hexColour(tokens.surface), bg: hexColour(tokens.bg) },
      theme: dark ? "dark" : "light", quality: "high", reducedMotion: reduced(), rng: rng
    };
  }

  /* Brightness cap: every material clamps its linear output before the sRGB encode, so no
     planet pixel exceeds ~86% white (0.70 linear) whatever the emissive terms add up to.
     Normal blending of capped layers cannot exceed the cap; no model uses additive blending
     (planets-a.js and planets-b.js checked: standard/physical materials only). A custom shader
     without <colorspace_fragment> gets the same clamp at the end of main(). */
  var CAP_GLSL = "gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(" + CAP_LINEAR.toFixed(3) + "));";
  function capMaterial(m) {
    if (!m || m.userData.__bdCap) return;
    m.userData.__bdCap = true;
    var prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = function (shader, rend) {
      if (prev) prev.call(this, shader, rend);
      var src = shader.fragmentShader;
      if (src.indexOf("#include <colorspace_fragment>") >= 0)
        shader.fragmentShader = src.replace("#include <colorspace_fragment>", CAP_GLSL + "\n#include <colorspace_fragment>");
      else if (/gl_FragColor/.test(src) && src.lastIndexOf("}") > 0) {
        var end = src.lastIndexOf("}");
        shader.fragmentShader = src.slice(0, end) + "  " + CAP_GLSL + "\n" + src.slice(end);
      }
    };
    m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : "") + "|bdcap"; };
    m.needsUpdate = true;
  }
  function materialsOf(group) {
    var set = [];
    group.traverse(function (o) {
      var m = o.material;
      if (!m) return;
      (Array.isArray(m) ? m : [m]).forEach(function (x) { if (x && set.indexOf(x) < 0) set.push(x); });
    });
    return set;
  }
  function reachOf(group) {                   // furthest vertex from the origin (as the wheel measures it)
    var max = 0, v = new THREE.Vector3(), mm = new THREE.Matrix4();
    try {
      group.updateMatrixWorld(true);
      group.traverse(function (o) {
        var pos = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
        if (!pos || !(o.isMesh || o.isLine || o.isPoints)) return;
        if (o.isInstancedMesh) {
          if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
          var sp = o.geometry.boundingSphere;
          for (var i = 0; i < o.count; i++) {
            o.getMatrixAt(i, mm); mm.premultiply(o.matrixWorld);
            v.copy(sp.center).applyMatrix4(mm);
            max = Math.max(max, v.length() + sp.radius * mm.getMaxScaleOnAxis());
          }
          return;
        }
        for (var k = 0; k < pos.count; k++) max = Math.max(max, v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld).length());
      });
    } catch (e) { return 1; }
    return isFinite(max) && max > 0 ? max : 1;
  }

  var SHELL_VERT = [
    "varying vec3 vN;", "varying vec3 vV;",
    "void main() {",
    "  vec4 mv = modelViewMatrix * vec4(position, 1.0);",
    "  vN = normalize(normalMatrix * normal);",
    "  vV = normalize(-mv.xyz);",
    "  gl_Position = projectionMatrix * mv;",
    "}"].join("\n");
  var SHELL_FRAG = [
    "uniform vec3 uColor;", "uniform float uStrength;", "uniform float uEdge;",
    "varying vec3 vN;", "varying vec3 vV;",
    "void main() {",
    "  float d = clamp(-dot(normalize(vN), normalize(vV)) / uEdge, 0.0, 1.0);",
    "  gl_FragColor = vec4(min(uColor, vec3(" + CAP_LINEAR.toFixed(3) + ")), pow(d, 1.6) * uStrength);",   // same cap as the planet
    "  #include <colorspace_fragment>",
    "}"].join("\n");

  function buildPlanet(id) {
    var build = modelMap && Object.prototype.hasOwnProperty.call(modelMap, id) ? modelMap[id] : null;
    if (!build) return null;
    var raw = null;
    try {
      raw = build(THREE, modelCtx());
      if (!raw || !raw.group || raw.group.isObject3D !== true || typeof raw.dispose !== "function") throw new Error("invalid model");
    } catch (error) {
      if (raw && typeof raw.dispose === "function") { try { raw.dispose(); } catch (e) { /* going anyway */ } }
      return null;
    }
    function num(v, d) { return typeof v === "number" && isFinite(v) ? v : d; }
    var radius = clamp(num(raw.radius, 0.7), 0.05, 1);
    var fit = Math.min(1, 1 / reachOf(raw.group));
    var p = {
      id: id, raw: raw, radius: radius, spin: clamp(num(raw.spin, 0), -6, 6),
      scene: new THREE.Scene(), holder: new THREE.Group(), tilt: new THREE.Group(), spinner: new THREE.Group(),
      light: new THREE.DirectionalLight(0xffffff, 1), ambient: new THREE.AmbientLight(0xffffff, 0.3),
      shell: null, mats: [], state: { selected: 0.6, hover: 0, depth: 1, reducedMotion: reduced() },
      s: ENTER_OFF, err: 0, errV: 0, prevTgt: null, init: false,
      op: reduced() ? 0 : 1, opApplied: -1, phase: Math.random() * 6.283, clock: 0, spinAngle: 0
    };
    p.tilt.rotation.z = clamp(num(raw.tilt, 0), -Math.PI, Math.PI);
    p.spinner.scale.setScalar(fit);
    p.spinner.add(raw.group);
    p.holder.add(p.tilt); p.tilt.add(p.spinner);
    var scale = D_OVER_C / 2 / (radius * fit);            // planet radius on screen = D / 2 at the arc plane
    p.holder.scale.setScalar(scale);
    var a = raw.atmosphere;
    if (a && typeof a === "object" && typeof a.color === "string" && /^#[0-9a-f]{6}$/i.test(a.color)) {
      var strength = Math.min(SHELL_MAX, clamp(num(a.strength, 0.5), 0, 1) * (dark ? 0.85 : 0.55));
      var material = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(a.color) }, uStrength: { value: strength },
                    uEdge: { value: Math.sqrt(1 - 1 / (SHELL * SHELL)) } },
        vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG,
        // normal blending in both themes: additive glow over a capped limb could pass 90% white
        side: THREE.BackSide, transparent: true, depthWrite: false, fog: false, blending: THREE.NormalBlending
      });
      p.shell = new THREE.Mesh(shellGeometry, material);
      p.shell.scale.setScalar(radius * fit * SHELL);
      p.shellStrength = strength;
      p.holder.add(p.shell);
    }
    p.mats = materialsOf(raw.group);
    p.mats.forEach(capMaterial);
    p.scene.add(p.holder, p.light, p.light.target, p.ambient);
    applyLightColours(p);
    p.holder.visible = false;                              // until its first step places it
    return p;
  }
  function applyLightColours(p) {
    var lightEnd = hexColour(tokens.light);
    p.light.color.set(lightEnd); p.ambient.color.set(lightEnd);
    p.light.intensity = Math.PI * (dark ? 0.9 : 0.75);
    p.ambient.intensity = dark ? 0.32 : 0.9;
  }
  function disposePlanet(p) {
    try { p.scene.remove(p.holder); } catch (e) { /* ignore */ }
    if (p.shell) { try { p.shell.material.dispose(); } catch (e) { /* ignore */ } p.shell = null; }
    try { p.raw.dispose.call(p.raw); } catch (e) { /* the model is going anyway */ }
  }
  function disposeAll() { planets.forEach(disposePlanet); planets = []; }

  function ensurePlanet(id) {
    for (var i = 0; i < planets.length; i++) if (planets[i].id === id) return planets[i];
    if (!THREE || !renderer) return null;
    while (planets.length >= MAX_PLANETS) {                // drop the one furthest gone (never cur or id)
      var drop = -1;
      for (var j = 0; j < planets.length; j++) {
        if (planets[j].id === cur || planets[j].id === id) continue;
        if (drop < 0 || planets[j].s >= planets[drop].s) drop = j;
      }
      if (drop < 0) break;
      disposePlanet(planets[drop]); planets.splice(drop, 1);
    }
    var p = buildPlanet(id);
    if (p) planets.push(p);
    return p;
  }

  // ------------------------------------------------------------------ renderer
  function resizeNow() {
    if (!renderer || !container) return;
    var C = Math.round(Math.min(container.clientWidth, container.clientHeight));
    if (C <= 0) return;
    size = C;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(C, C, false);
    camera.aspect = 1;
    camera.setViewOffset(2 * C, 2 * C, 0, C, C, C);        // the lower-left quarter: the corner is the optical centre
    camera.updateProjectionMatrix();
    wake();
  }
  function onLost(event) {
    event.preventDefault();
    ctxLost = true; active = false; activating = false; measuring++; track = null;
    setActive(false);
    stopLoop(); disposeAll();
  }
  function onRestored() {
    ctxLost = false;
    evaluate();
  }
  function attachCanvas(c) {
    c.style.width = "100%"; c.style.height = "100%"; c.style.display = "block";
    c.addEventListener("webglcontextlost", onLost);
    c.addEventListener("webglcontextrestored", onRestored);
  }
  function detachCanvas(c) {
    c.removeEventListener("webglcontextlost", onLost);
    c.removeEventListener("webglcontextrestored", onRestored);
  }
  function createRenderer() {
    renderer = new THREE.WebGLRenderer({ canvas: canvas, alpha: true, premultipliedAlpha: true, antialias: true, powerPreference: "low-power" });
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    shellGeometry = new THREE.SphereGeometry(1, 32, 20);
    camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 60);
    camera.position.set(0, 0, 1 / Math.tan(FOV * Math.PI / 360));   // the full view is exactly 2 C tall at z = 0
    tmpV = new THREE.Vector3();
    resizeNow();
  }
  /* Give the GPU back. A force-lost context cannot be reused, so the canvas is swapped for a fresh clone. */
  function release() {
    clearTimeout(releaseTimer); releaseTimer = 0;
    measuring++;                                           // cancels a pending measure
    track = null; skipObj = null;
    if (canvas) canvas.style.visibility = "";
    stopLoop();
    disposeAll();
    if (shellGeometry) { try { shellGeometry.dispose(); } catch (e) { /* ignore */ } shellGeometry = null; }
    if (renderer) {
      try { renderer.dispose(); renderer.forceContextLoss(); } catch (e) { /* ignore */ }
      renderer = null;
      if (canvas && canvas.parentNode) {
        var fresh = canvas.cloneNode(false);
        detachCanvas(canvas);
        canvas.parentNode.replaceChild(fresh, canvas);
        canvas = fresh; attachCanvas(canvas);
      }
    }
    camera = null; active = false; activating = false;
    setActive(false);
  }

  // ------------------------------------------------------------------ lifecycle
  function evaluate() {
    try {
      if (wanted()) {
        if (!active) activate(); else wake();
      } else if (active || activating || renderer) deactivate();
    } catch (error) { fail(error); }
  }
  /* Off: flip data-active first and keep the last frame on the canvas while app.css fades the
     box out (300 ms), then give the GPU back. Coming back within that time cancels the release. */
  function deactivate() {
    measuring++; activating = false;
    if (active) { active = false; stopLoop(); }
    setActive(false);
    if (canvas) canvas.style.visibility = "";
    if (renderer && !releaseTimer) releaseTimer = setTimeout(function () { releaseTimer = 0; if (!active && !activating) release(); }, FADE_OUT_MS);
  }
  /* On: load, then show the (still empty, hidden-canvas) box so it can be measured. The box is
     display:none while data-active is "false", so its size reads 0 until then. After one frame
     the box is measured (retrying for MEASURE_TRIES frames, then staying off until the next
     resize); the first frame is drawn with the canvas still hidden, then the canvas is shown,
     so the CSS fade-in never shows an empty or wrongly sized canvas. */
  function activate() {
    if (activating || active || failed || measureFailed) return;
    activating = true;
    clearTimeout(releaseTimer); releaseTimer = 0;
    load().then(function () {
      if (!activating) return;                             // switched off meanwhile
      if (!wanted()) { activating = false; return; }
      readTheme();
      if (!renderer) createRenderer();
      ctxLost = false;
      var token = ++measuring, tries = 0;
      canvas.style.visibility = "hidden";
      setActive(true);
      requestAnimationFrame(function measure() {
        try {
          if (token !== measuring || !activating) return;
          if (!wanted()) { deactivate(); return; }
          if (Math.min(container.clientWidth, container.clientHeight) <= 0) {
            if (++tries < MEASURE_TRIES) { requestAnimationFrame(measure); return; }
            measureFailed = true;                          // stays off; a resize tries again
            deactivate();
            return;
          }
          activating = false; active = true;
          resizeNow();
          startAtRest();
          var now = performance.now();
          step(0, now); draw();
          lastNow = now; lastRender = now;
          canvas.style.visibility = "";
          wake();
        } catch (error) { fail(error); }
      });
    }).catch(function (error) { activating = false; fail(error); });
  }
  /* Start (and every snap): the wheel's current view at rest, no arc. A transition already
     running at this moment (the startup pair, or a move made before 3D was ready) is skipped. */
  function startAtRest() {
    var w = api();
    if (w && typeof w.selectedId === "string" && w.selectedId) cur = w.selectedId;
    skipObj = w && w.transition && typeof w.transition === "object" ? w.transition : null;
    eventTr = null;
    snapTo(cur);
  }
  function snapTo(id) {
    track = null;
    if (!id) return;
    cur = id;
    for (var i = planets.length - 1; i >= 0; i--) {         // everything else goes off screen at once
      if (planets[i].id !== id) { disposePlanet(planets[i]); planets.splice(i, 1); }
    }
    var p = ensurePlanet(id);
    if (p) { p.init = false; p.atRest = true; p.op = 1; p.opApplied = -1; }
  }
  function checkTheme() {
    if (!active || !renderer) return;
    var key = themeKey;
    readTheme();
    if (key === themeKey) return;
    var old = planets;                                     // rebuild every model, keep its place on the arc
    planets = [];
    old.forEach(function (o) {
      var n = buildPlanet(o.id);
      if (n) { n.s = o.s; n.err = o.err; n.errV = o.errV; n.prevTgt = o.prevTgt; n.init = o.init; n.phase = o.phase; n.op = o.op; n.spinAngle = o.spinAngle; planets.push(n); }
      disposePlanet(o);
    });
    wake();
  }

  // ------------------------------------------------------------------ the loop
  function stopLoop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } lastNow = 0; }
  function wake() {
    if (!active || raf || !canRun()) return;
    lastNow = 0; lastRender = 0;
    raf = requestAnimationFrame(frame);
  }
  /* The wheel's transition as published ({ obj, from, to, p }), or null. obj is the wheel's
     transition object: a new object means a new (or interrupting) move. */
  function sourceTransition(now) {
    var w = api(), tr = w && w.transition;
    if (tr && typeof tr === "object" && typeof tr.to === "string" && typeof tr.progress === "number" && isFinite(tr.progress))
      return { obj: tr, from: typeof tr.from === "string" ? tr.from : null, to: tr.to, p: clamp(tr.progress, 0, 1) };
    if (w && "transition" in w) return null;               // the wheel publishes transitions: none running
    if (eventTr) {
      var p = (now - eventTr.t0) / eventTr.dur;
      if (p >= 1) { eventTr = null; return null; }
      return { obj: eventTr, from: eventTr.from, to: eventTr.to, p: smooth(p) };
    }
    return null;
  }
  /* progress is elapsed-time based on the wheel side: it can lag at the first 3D frame or jump
     to 1 when a hidden tab returns. It is only a TARGET here: track.q follows it, critically
     damped; a step of more than PROGRESS_JUMP in one frame snaps to the end state instead. */
  function followTransition(dt, now) {
    var src = sourceTransition(now);
    if (src && (!track || src.obj !== track.obj)) {
      if (src.obj === skipObj || src.from === null || src.to === src.from) {
        if (src.to !== cur) snapTo(src.to);                // from null / already running: no arc
        track = null;
        skipObj = src.obj;                                 // keep ignoring this one until it ends
        return;
      }
      cur = src.to;
      track = { obj: src.obj, from: src.from, to: src.to, raw: 0, q: 0, qv: 0 };
      ensurePlanet(src.from); ensurePlanet(src.to);
    }
    if (!track) {
      if (!src) skipObj = null;
      var w = api();                                       // safety net: missed a change while idle
      if (!src && w && typeof w.selectedId === "string" && w.selectedId && w.selectedId !== cur) snapTo(w.selectedId);
      return;
    }
    var raw = src && src.obj === track.obj ? src.p : 1;    // the move ended (or was replaced): its end is 1
    if (Math.abs(raw - track.raw) > PROGRESS_JUMP) { snapTo(track.to); return; }
    track.raw = raw;
    var e0 = track.q - raw, v0 = track.qv, ex = Math.exp(-PROGRESS_W * dt), k = v0 + PROGRESS_W * e0;
    track.q = clamp(raw + (e0 + k * dt) * ex, 0, 1);
    track.qv = (v0 - PROGRESS_W * k * dt) * ex;
    if (raw >= 1 && track.q > 0.998 && Math.abs(track.qv) < 0.01) track = null;   // settled at rest
  }
  function swayOf(p, now) {
    if (reduced()) return 0;
    var w = api(), lay = w && w.layout && w.layout[p.id] || null;
    var period = lay && typeof lay.periodSec === "number" && lay.periodSec > 0 ? lay.periodSec : 60;
    var ecc = lay && typeof lay.eccentricity === "number" && isFinite(lay.eccentricity) ? clamp(lay.eccentricity, 0, 0.5) : 0;
    var P = clamp(period / 6, 14, 90);                     // inner planets (short period) sway faster
    var ph = now / 1000 * 2 * Math.PI / P + p.phase;
    return SWAY_DEG * (1 + ecc) * (Math.sin(ph) + 0.3 * ecc * Math.sin(2.3 * ph + 1.1));
  }
  function targetOf(p, T, now) {
    if (reduced()) return 0;
    var sway = swayOf(p, now);
    if (T) {
      var q = T.q;
      if (p.id === T.to) return ENTER_OFF * (1 - q) + sway * q;
      if (p.id === T.from) return EXIT_OFF * q + sway * (1 - q);
      return EXIT_OFF;
    }
    return p.id === cur ? sway : EXIT_OFF;
  }
  function animating() {
    if (planets.length > 1 || track) return true;
    if (sourceTransition(performance.now())) return true;
    for (var i = 0; i < planets.length; i++) {
      var p = planets[i];
      if (!p.init || Math.abs(p.err) > 0.02 || Math.abs(p.errV) > 0.05 || p.op < 1) return true;
    }
    return false;
  }
  function setOpacity(p, op) {
    if (p.opApplied === op) return;
    p.opApplied = op;
    p.mats.forEach(function (m) {
      if (m.userData.__bdO === undefined) { m.userData.__bdO = m.opacity; m.userData.__bdT = m.transparent; }
      m.opacity = m.userData.__bdO * op;
      m.transparent = op < 1 || m.userData.__bdT;
      m.needsUpdate = true;
    });
    if (p.shell) p.shell.material.uniforms.uStrength.value = p.shellStrength * op;
  }
  function step(dt, now) {
    followTransition(dt, now);
    var T = track, rm = reduced();
    var sunX = -(window.innerWidth / size) - SUN_X_EXTRA, sunY = -(window.innerHeight / (2 * size));
    var sunZ = Math.abs(sunX) * SUN_Z_FRAC;
    for (var i = planets.length - 1; i >= 0; i--) {
      var p = planets[i];
      var tgt = targetOf(p, T, now);
      if (!p.init) {                                       // a snapped planet starts exactly at its target (rest)
        p.init = true; p.s = rm || p.atRest ? tgt : ENTER_OFF; p.atRest = false;
        p.err = p.s - tgt; p.errV = 0; p.prevTgt = tgt;
      }
      else if (Math.abs(tgt - p.prevTgt) > JUMP_DEG) p.err += p.prevTgt - tgt;       // never jump: absorb the step
      p.prevTgt = tgt;
      // critically damped decay of the error (exact solution)
      var e0 = p.err, v0 = p.errV, ex = Math.exp(-SPRING_W * dt), k = v0 + SPRING_W * e0;
      p.err = (e0 + k * dt) * ex;
      p.errV = (v0 - SPRING_W * k * dt) * ex;
      p.s = tgt + p.err;
      var gone;
      if (rm) {
        p.op = clamp(p.op + (p.id === cur ? 1 : -1) * dt / (FADE_MS / 1000), 0, 1);
        gone = p.id !== cur && p.op <= 0;
      } else {
        p.op = 1;
        gone = p.id !== cur && (!T || p.id !== T.to) && p.s >= EXIT_OFF - 0.05;
      }
      if (gone) { disposePlanet(p); planets.splice(i, 1); continue; }
      if (rm || p.opApplied !== 1) setOpacity(p, p.op);
      var pos = arcPoint(p.s, tmpV);
      p.holder.position.set(pos.x, pos.y, 0);
      p.holder.visible = true;
      // the sun is off screen to the left: the terminator follows the planet along its arc
      var dx = sunX - pos.x, dy = sunY - pos.y, dz = sunZ, len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      p.light.position.set(pos.x + dx / len * 5, pos.y + dy / len * 5, dz / len * 5);
      p.light.target.position.set(pos.x, pos.y, 0);
      if (!rm) { p.spinAngle = (p.spinAngle + p.spin * dt) % (Math.PI * 2); p.spinner.rotation.y = p.spinAngle; }
      p.clock += dt;
      p.state.reducedMotion = rm;
      if (typeof p.raw.update === "function") {
        try { p.raw.update.call(p.raw, dt, p.clock, p.state); } catch (e) { /* a broken update is skipped */ }
        if (rm) { p.opApplied = -1; setOpacity(p, p.op); }
      }
    }
  }
  function draw() {
    renderer.clear();
    for (var i = 0; i < planets.length; i++) if (planets[i].holder.visible) renderer.render(planets[i].scene, camera);
  }
  function frame(now) {
    raf = 0;
    if (!active || !canRun()) { lastNow = 0; return; }
    var busy = animating(), rm = reduced();
    var gap = rm ? 16 : busy ? FPS_BUSY_GAP : FPS_IDLE_GAP;
    if (lastRender && now - lastRender < gap - 2) { raf = requestAnimationFrame(frame); return; }
    var dt = lastNow ? Math.min(0.25, (now - lastNow) / 1000) : 1 / 30;
    lastNow = now; lastRender = now;
    try { step(dt, now); draw(); } catch (error) { fail(error); return; }
    if (rm && !animating()) { lastNow = 0; return; }       // reduced motion: one render per view change
    raf = requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------ events
  function onWheelChange(event) {
    try {
      var d = event && event.detail || {};
      if (typeof d.to !== "string" || !d.to) return;
      // Only the live 3D wheel drives the planet; activation reads selectedId afresh anyway
      if (!rendererIs3d() || !active) return;
      var w = api(), from = typeof d.from === "string" ? d.from : null;
      if (from === null) { eventTr = null; snapTo(d.to); wake(); return; }   // initial selection: at rest, no arc
      if (!(w && "transition" in w)) {                      // older wheel without transition: clock it here
        var dur = typeof d.duration === "number" && d.duration > 0 ? (d.duration < 20 ? d.duration * 1000 : d.duration)
          : w && typeof w.selectDurationMs === "number" && w.selectDurationMs > 0 ? w.selectDurationMs : DEFAULT_DURATION;
        eventTr = { from: from, to: d.to, t0: performance.now(), dur: dur };
      }
      wake();                                               // followTransition() picks the move up next frame
    } catch (error) { fail(error); }
  }
  function watchNav(tries) {
    nav = document.getElementById("wheel");
    if (!nav) { if (tries < 40) setTimeout(function () { watchNav(tries + 1); }, 500); return; }
    if (navObserver) navObserver.disconnect();
    navObserver = new MutationObserver(evaluate);
    navObserver.observe(nav, { attributes: true, attributeFilter: ["data-renderer"] });
    if (!cur && api() && typeof api().selectedId === "string") cur = api().selectedId || null;
    evaluate();
  }

  function init() {
    container = document.getElementById("backdrop-planet");
    canvas = document.getElementById("backdrop-planet-canvas");
    if (!container || !canvas) return;
    attachCanvas(canvas);
    setActive(false);
    document.addEventListener("orbix:wheel-change", onWheelChange);
    document.addEventListener("visibilitychange", function () { if (document.hidden) stopLoop(); else wake(); });
    document.addEventListener("orbix:vt-start", function () { vt = true; stopLoop(); });
    document.addEventListener("orbix:vt-end", function () { vt = false; checkTheme(); wake(); });
    window.addEventListener("resize", function () {
      if (measureFailed) { measureFailed = false; evaluate(); }   // a box that measured 0 gets another try
      resizeNow();
    });
    if (window.ResizeObserver) { ro = new ResizeObserver(resizeNow); ro.observe(container); }
    new MutationObserver(checkTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    if (reduceMq) {
      var onMq = function () { if (active) { planets.forEach(function (p) { p.opApplied = -1; }); wake(); } };
      if (reduceMq.addEventListener) reduceMq.addEventListener("change", onMq); else if (reduceMq.addListener) reduceMq.addListener(onMq);
    }
    watchNav(0);
  }

  try { init(); } catch (error) { fail(error); }
})();
