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
   ?cam=<degrees>. Every scene colour is read from the theme tokens and
   re-read on "orbix:theme". If WebGL, the import or the context fails, the
   2D renderer below takes over; it is also the phone layout.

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
  var THREE_URL = new URL("../vendor/three.module.js", document.currentScript.src).href;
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

  // The old renderer below remains live until a complete WebGL frame succeeds.
  // This scene shares its navigation state, spring and input handlers.
  function createSolarScene(THREE, nav, onLost) {
    var elevation = CAMERA_ELEVATION_DEG;
    var camParam = new URLSearchParams(location.search).get("cam");
    if (camParam !== null && camParam.trim() && isFinite(Number(camParam))) elevation = clamp(Number(camParam), 5, 90);
    var renderer = new THREE.WebGLRenderer({ alpha: false, antialias: true, powerPreference: "low-power", preserveDrawingBuffer: true });
    var canvas = renderer.domElement;
    canvas.className = "wheel__scene";
    canvas.setAttribute("aria-hidden", "true");
    nav.prepend(canvas);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(24, 1, 0.1, 180);
    var el = elevation * Math.PI / 180;
    var ambient = new THREE.AmbientLight(undefined, 1.5);      // colours come from theme()
    var light = new THREE.PointLight(undefined, 230, 0, 1.4);
    light.position.set(0, 0, 0);
    scene.add(ambient, light);
    var resources = new Set(), modelResources = new Set(), buildingBodies = false;
    var bodies = [], orbits = [], disposed = false;
    var width = 1, height = 1, cameraOffset = 0, lastItems = [];
    var textures = [];
    var cleanup;
    try {
    cleanup = dispose;
    var forward = new THREE.Vector3(), ray = new THREE.Vector3();
    var lanes = [[0.78, 0.49], [0.27, 0.16], [0.62, 0.23], [0.29, 0.34], [0.54, 0.61], [0.24, 0.69], [0.74, 0.81], [0.40, 0.88]];
    function own(resource) {
      resources.add(resource);
      if (buildingBodies) modelResources.add(resource);
      return resource;
    }
    function material(flat) {
      return own(new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0, flatShading: !!flat }));
    }
    function mesh(geometry, mat, parent) {
      var object = new THREE.Mesh(own(geometry), mat);
      parent.add(object);
      return object;
    }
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
    mesh(new THREE.SphereGeometry(0.78, 32, 24), sunMaterial, sun);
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

    // Each id has a silhouette/detail independent of colour. All details are
    // actual geometry receiving the sun's point light, without image assets.
    // Materials are kept on the group so theme() can recolour them in place.
    function planet(item, index) {
      var id = PLANETS[item.id] || index % 8 + 1;
      var group = new THREE.Group();
      var mats = { id: id, base: material(id === 8), pale: material(), dark: material(), rim: material() };
      group.userData.mats = mats;
      mesh(id === 8 ? new THREE.IcosahedronGeometry(0.57, 0) : new THREE.SphereGeometry(0.55, 28, 20), mats.base, group);
      if (id === 1) { // Raised polar ice cap and two continental shelves.
        mats.cap = material();
        var cap = mesh(new THREE.SphereGeometry(0.558, 24, 12, 0, Math.PI * 2, 0, 0.58), mats.cap, group);
        cap.rotation.z = -0.3;
        for (var c = 0; c < 2; c++) {
          var continent = mesh(new THREE.SphereGeometry(0.2, 12, 8), mats.pale, group);
          continent.scale.set(1, 0.6, 0.3); continent.position.set(c ? 0.22 : -0.18, c ? -0.18 : 0.07, 0.49);
        }
      } else if (id === 2) { // Three raised crater rims on a rocky body.
        [[-0.18, 0.19], [0.2, -0.08], [-0.12, -0.25]].forEach(function (p) {
          var crater = mesh(new THREE.TorusGeometry(0.11, 0.032, 6, 18), mats.pale, group);
          crater.position.set(p[0], p[1], Math.sqrt(0.55 * 0.55 - p[0] * p[0] - p[1] * p[1]));
          crater.lookAt(crater.position.clone().multiplyScalar(2));
        });
      } else if (id === 3) { // Geometric equatorial bands on a gas giant.
        [-0.28, -0.09, 0.15, 0.31].forEach(function (y, band) {
          var belt = mesh(new THREE.TorusGeometry(Math.sqrt(0.55 * 0.55 - y * y), 0.035, 6, 40), band % 2 ? mats.dark : mats.pale, group);
          belt.rotation.x = Math.PI / 2; belt.position.y = y;
        });
      } else if (id === 4) { // Two orbiting moons with different sizes.
        [-1, 1].forEach(function (side) {
          var moon = mesh(new THREE.SphereGeometry(side < 0 ? 0.14 : 0.1, 12, 8), mats.rim, group);
          moon.position.set(side * 0.84, side * 0.25, 0.15);
        });
      } else if (id === 5) { // Broad inclined Saturn ring, with a second rim.
        [0.82, 1.02].forEach(function (r) {
          var ring = mesh(new THREE.TorusGeometry(r, 0.055, 6, 56), mats.rim, group);
          ring.rotation.set(1.13, 0.2, -0.32);
        });
      } else if (id === 6) { // Oblate giant with a raised oval storm.
        group.scale.y = 0.84;
        mats.storm = material();
        var storm = mesh(new THREE.SphereGeometry(0.16, 16, 10), mats.storm, group);
        storm.scale.set(1.5, 0.65, 0.35); storm.position.set(0.13, -0.08, 0.53);
      } else if (id === 7) { // Three bright meridian ribs on a dark world.
        for (var rib = 0; rib < 3; rib++) {
          var meridian = mesh(new THREE.TorusGeometry(0.565, 0.025, 5, 40), mats.pale, group);
          meridian.rotation.y = rib * Math.PI / 3;
        }
      }
      scene.add(group);
      return group;
    }
    function clearBodies() {
      bodies.concat(orbits).forEach(function (object) {
        scene.remove(object);
      });
      modelResources.forEach(function (resource) { resource.dispose(); resources.delete(resource); });
      modelResources.clear();
      bodies = []; orbits = [];
    }
    function setItems(items) {
      clearBodies(); lastItems = items.slice();
      buildingBodies = true;
      try {
      items.forEach(function (item, index) {
        bodies.push(planet(item, index));
        var vertices = [];
        for (var v = 0; v <= 128; v++) { var a = v / 128 * Math.PI * 2; vertices.push(Math.cos(a), 0, Math.sin(a)); }
        var geometry = own(new THREE.BufferGeometry()); geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
        var line = new THREE.Line(geometry, own(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.24 })));
        scene.add(line); orbits.push(line);
      });
      } finally { buildingBodies = false; }
    }
    function resize() {
      width = nav.clientWidth; height = nav.clientHeight;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(1500000 / Math.max(1, width * height))));
      renderer.setSize(width, height, false);
      camera.aspect = width / Math.max(1, height);
      // Camera target is offset so the sun projects near the left edge.
      var halfWidth = 32 * Math.tan(12 * Math.PI / 180) * camera.aspect;
      var offset = halfWidth * 0.88;
      cameraOffset = offset;
      camera.position.set(offset, Math.sin(el) * 32, Math.cos(el) * 32);
      camera.lookAt(offset, 0, 0); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      camera.getWorldDirection(forward);
    }
    // Every colour in the scene, from the current theme tokens
    function theme() {
      var t = readTokens(nav), dark = document.documentElement.getAttribute("data-theme") === "dark";
      var bg = hexColour(t.bg), lightEnd = hexColour(t.light);
      renderer.setClearColor(bg); fog.color.set(bg);
      ambient.color.set(lightEnd); light.color.set(lightEnd);
      ambient.intensity = dark ? 0.48 : 2.1;
      light.intensity = dark ? 250 : 310;
      sunMaterial.color.set(hexColour(t.accent));
      sunMaterial.emissive.set(hexColour(mixColour(t.light, t.accent, 0.6)));
      stars.children.forEach(function (points) { points.material.color.set(hexColour(t.ink)); points.material.opacity = dark ? 0.8 : 0.4; });
      orbits.forEach(function (line) { line.material.color.set(hexColour(t.ink2)); });
      var colours = planetColours(t);
      var soft = mixColour(t.surface, t.accent, 0.85);       // surface end, a breath of accent
      var hard = mixColour(t.ink, t.accent, 0.8);            // ink end, a breath of accent
      var rim = hexColour(mixColour(t.ink, t.accent, 0.65)); // rings and moons: always reads on the sky
      bodies.forEach(function (group) {
        var mats = group.userData.mats, base = colours[(mats.id - 1) % colours.length];
        // "pale" is the detail that stands out most on this planet, "dark" the other one
        var first = contrastOf(soft, base) >= contrastOf(hard, base) ? soft : hard;
        mats.base.color.set(hexColour(base));
        mats.pale.color.set(hexColour(first));
        mats.dark.color.set(hexColour(first === soft ? hard : soft));
        mats.rim.color.set(rim);
        if (mats.cap) mats.cap.color.set(lightEnd);
        if (mats.storm) mats.storm.color.set(hexColour(mixColour(t.ink, t.accent, 0.5)));
      });
      textures.forEach(function (entry) { paintTexture(entry, t); });
    }
    function rest(rank) {
      var lane = lanes[rank % lanes.length];
      if (bodies.length > lanes.length && rank > 0) {
        var row = Math.floor((rank - 1) / 2), rows = Math.ceil((bodies.length - 1) / 2);
        lane = [rank % 2 ? 0.25 : 0.52, 0.12 + row * 0.74 / Math.max(1, rows - 1)];
      }
      // Unproject separated screen lanes onto planes at increasing camera depth.
      // This guarantees distinct, on-screen resting targets for every slot and ?cam.
      ray.set(lane[0] * 2 - 1, 1 - lane[1] * 2, 0.5).unproject(camera).sub(camera.position).normalize();
      // Intersect near the common orbital plane, allowing only modest vertical
      // separation in the default side view. Clamp depth for readable targets.
      var groundDepth = ray.y < -0.001 ? -camera.position.y / ray.y * ray.dot(forward) : 80;
      var depth = rank === 0 ? 21 : clamp(groundDepth, 26 + rank * 0.25, 80);
      var point = camera.position.clone().addScaledVector(ray, depth / ray.dot(forward));
      return { radius: Math.hypot(point.x, point.z), angle: Math.atan2(point.z, point.x), y: point.y };
    }
    function draw(position, drift, options) {
      if (disposed || !bodies.length) return;
      camera.position.x = cameraOffset + (reduce.matches ? 0 : Math.sin(drift * 0.025) * 0.035);
      camera.lookAt(cameraOffset, 0, 0); camera.updateMatrixWorld(); camera.getWorldDirection(forward);
      var count = bodies.length, baseIndex = Math.floor(position), fraction = position - baseIndex;
      var unit = 600 / Math.max(300, height);
      for (var i = 0; i < count; i++) {
        var rankA = ((i - baseIndex) % count + count) % count;
        var rankB = ((i - baseIndex - 1) % count + count) % count;
        var a = rest(rankA), b = rest(rankB), turn = b.angle - a.angle;
        turn = Math.atan2(Math.sin(turn), Math.cos(turn));
        var angle = a.angle + turn * fraction, radius = a.radius + (b.radius - a.radius) * fraction;
        var body = bodies[i];
        body.position.set(Math.cos(angle) * radius, a.y + (b.y - a.y) * fraction, Math.sin(angle) * radius);
        var active = Math.max(0, 1 - Math.abs(position - i));
        // Orbiting groups stay on their plane; details do not spin under reduced motion.
        // Distant gas/rock worlds are physically larger so every silhouette stays
        // readable, while the nearer selected world still has the largest disc.
        body.scale.setScalar(unit * 0.68 * (1 + active * 0.4) * Math.max(1, body.position.distanceTo(camera.position) / 40));
        if (PLANETS[lastItems[i].id] === 6) body.scale.y *= 0.84;
        orbits[i].scale.set(radius, 1, radius); orbits[i].position.y = body.position.y;
        var screen = body.position.clone().project(camera), li = options[i];
        var viewDepth = -body.position.clone().applyMatrix4(camera.matrixWorldInverse).z;
        var modelRadius = PLANETS[lastItems[i].id] === 5 ? 1.08 : PLANETS[lastItems[i].id] === 4 ? 0.98 : 0.6;
        var hitSize = clamp(modelRadius * body.scale.x * height / (viewDepth * Math.tan(12 * Math.PI / 180)), 44, 100);
        li.style.setProperty("--hit-size", hitSize.toFixed(1) + "px");
        li.style.transform = "translate3d(" + ((screen.x + 1) * width / 2).toFixed(2) + "px," + ((1 - screen.y) * height / 2).toFixed(2) + "px,0)";
        li.style.zIndex = String(Math.round(1000 - screen.z * 100));
        li.style.pointerEvents = "";
        li.style.setProperty("--near", active.toFixed(3));
        li.style.setProperty("--label-o", "1");
        li.style.setProperty("--fade", "1");
        li.querySelector("button").tabIndex = 0;
      }
      // Parallax moves the sky independently; rest positions stay click-stable.
      stars.rotation.y = reduce.matches ? 0 : Math.sin(drift * 0.025) * 0.035 + position * 0.015;
      stars.rotation.x = reduce.matches ? 0 : Math.sin(drift * 0.018) * 0.012;
      renderer.render(scene, camera);
    }
    function lost(event) { event.preventDefault(); onLost(); }
    canvas.addEventListener("webglcontextlost", lost);
    function dispose() {
      if (disposed) return; disposed = true;
      canvas.removeEventListener("webglcontextlost", lost);
      resources.forEach(function (resource) { resource.dispose(); }); resources.clear();
      modelResources.clear(); scene.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    }
    resize(); theme();
    return { setItems: setItems, resize: resize, theme: theme, draw: draw, dispose: dispose };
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
    var solar = null, three = null, alive = true, failed3D = false;
    var removers = [], observers = [];
    function listen(element, type, fn, options) {
      element.addEventListener(type, fn, options);
      removers.push(function () { element.removeEventListener(type, fn, options); });
    }
    function use3D() { return solar && !narrow.matches && window.innerHeight > 540; }
    function fallback() {
      if (solar) solar.dispose();
      solar = null; failed3D = true;
      nav.querySelectorAll(".wheel__scene").forEach(function (cv) { cv.remove(); });
      nav.classList.remove("wheel--3d");
      nav.dataset.renderer = "2d";
      relayout(); kick();
    }
    function load3D() {
      if (paused() || failed3D || narrow.matches || window.innerHeight <= 540 || solar) return;
      if (!three) {
        if (!threeLoad) threeLoad = import(THREE_URL);
        threeLoad.then(function (module) { if (alive) { three = module; load3D(); } }, function () { if (alive) fallback(); });
        return;
      }
      try {
        solar = createSolarScene(three, nav, fallback);
        solar.setItems(items); solar.theme();
        nav.classList.add("wheel--3d");
        solar.resize(); solar.draw(pos, drift, opts_);
        nav.dataset.renderer = "webgl";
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
    var opts_ = [];
    nav.classList.toggle("wheel--nofx", !FX);
    nav.dataset.renderer = "2d";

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
      if (solar && (narrow.matches || window.innerHeight <= 540)) { solar.dispose(); solar = null; }
      nav.classList.toggle("wheel--arc", geo.horizontal);
      nav.classList.toggle("wheel--3d", !!use3D());
      if (solar) solar.resize();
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
    var paintedTheme = document.documentElement.getAttribute("data-theme");
    function repaintTheme() {
      var theme = document.documentElement.getAttribute("data-theme");
      if (theme === paintedTheme) return;
      paintedTheme = theme;
      starKey = "";
      paintStars();
      if (solar) solar.theme();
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
    function ambienceOn() { return FX && !reduce.matches && !paused() && n > 0; }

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
      var ambient = tickAmbience(now, moving);
      if (!ambient && !(free || Math.abs(target - pos) >= 0.0015 || Math.abs(vel) >= 0.01)) {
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
      if (lastAmb && now - lastAmb < 1000 / (use3D() ? 12 : T.ambientFps) - 2) return true;
      var dtA = lastAmb ? Math.min(0.1, (now - lastAmb) / 1000) : 0;
      lastAmb = now;
      drift = (drift + dtA) % 3600;
      if (use3D()) { if (!alreadyDrawn) draw(); }
      else { applyStars(); stepComet(now); }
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
      var delta = use3D() ? ((e.clientX - drag.x) - (e.clientY - drag.y)) / 90 : -d / geo.step;
      if (use3D()) { drag.x = e.clientX; drag.y = e.clientY; }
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

    return {
      setItems: setItems,
      spinTo: spinTo,
      focus: focusSelected,
      destroy: function () {
        alive = false;
        if (raf) cancelAnimationFrame(raf);
        clearTimeout(wheelTimer);
        removers.forEach(function (remove) { remove(); });
        observers.forEach(function (observer) { observer.disconnect(); });
        if (solar) solar.dispose();
        nav.classList.remove("wheel--3d"); nav.textContent = "";
      }
    };
  }

  window.OrbixWheel = { create: create, tunables: T };
})();
