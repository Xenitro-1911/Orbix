/* Orbix: planet models A (overview, invoices, add, insights).

   ES module, loaded by the wheel loader:  export const models = { viewId: build }.
   build(THREE, ctx) -> { group, radius, tilt, spin, atmosphere, update(dt, t, s), dispose() }.
   THREE is passed in (never imported). Procedural only: two canvas textures per
   planet (colour + bump or emissive, 512x256 at "high", 256x128 at "low"), no
   lights added, every geometry / material / texture released in dispose().
   Errors are left to throw: the loader falls back to the built-in model. */

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* ---------- shared kit: colour, canvas textures, disposal ---------- */
function kit(THREE, ctx) {
  const res = [];
  const hq = ctx.quality !== "low";
  const light = ctx.theme === "light";
  const hsl = { h: 0, s: 0, l: 0 };
  const own = (o) => { res.push(o); return o; };
  // light theme: planets sit a little deeper so they hold against the pale sky
  const lt = (l) => (light ? l - 0.06 : l);
  // hue shift (degrees), saturation multiplier, absolute lightness, all in sRGB terms
  function col(hex, dh, ds, l) {
    const c = new THREE.Color(hex);
    c.getHSL(hsl, THREE.SRGBColorSpace);
    c.setHSL((((hsl.h + dh / 360) % 1) + 1) % 1, clamp(hsl.s * ds, 0, 1), clamp(l, 0, 1), THREE.SRGBColorSpace);
    return c;
  }
  const rgb = (c) => { const h = c.getHex(THREE.SRGBColorSpace); return [(h >> 16) & 255, (h >> 8) & 255, h & 255]; };
  const hex = (c) => "#" + c.getHexString(THREE.SRGBColorSpace);
  function ramp(stops, t, o) {
    const x = clamp(t, 0, 1) * (stops.length - 1);
    const i = Math.min(Math.floor(x), stops.length - 2);
    const f = sstep(0, 1, x - i), a = stops[i], b = stops[i + 1];
    o[0] = a[0] + (b[0] - a[0]) * f; o[1] = a[1] + (b[1] - a[1]) * f; o[2] = a[2] + (b[2] - a[2]) * f;
  }
  function toward(o, c, m) { o[0] += (c[0] - o[0]) * m; o[1] += (c[1] - o[1]) * m; o[2] += (c[2] - o[2]) * m; }
  // periodic-in-u noise field, returns -1..1
  function field(rng, n, maxX, maxY) {
    const A = [], X = [], Y = [], P = [];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      A.push(1 / (1 + i * 0.6)); X.push(1 + Math.floor(rng() * maxX));
      Y.push((rng() * 2 - 1) * maxY); P.push(rng() * TAU); sum += A[i];
    }
    return (u, v) => {
      let a = 0;
      for (let i = 0; i < n; i++) a += A[i] * Math.sin(TAU * X[i] * u + Y[i] * TAU * v + P[i]);
      return a / sum;
    };
  }
  const W = hq ? 512 : 256, H = hq ? 256 : 128;
  // paints two canvases in one pass: fn(u, v, rgbOut) fills colour and returns a 0..1 value
  function pxPair(fn) {
    const ca = document.createElement("canvas"), cb = document.createElement("canvas");
    ca.width = cb.width = W; ca.height = cb.height = H;
    const ga = ca.getContext("2d"), gb = cb.getContext("2d");
    const ia = ga.createImageData(W, H), ib = gb.createImageData(W, H);
    const da = ia.data, db = ib.data, o = [0, 0, 0];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const g = fn((x + 0.5) / W, (y + 0.5) / H, o);
        const i = (y * W + x) * 4, k = clamp(g, 0, 1) * 255;
        da[i] = clamp(o[0], 0, 255); da[i + 1] = clamp(o[1], 0, 255); da[i + 2] = clamp(o[2], 0, 255); da[i + 3] = 255;
        db[i] = db[i + 1] = db[i + 2] = k; db[i + 3] = 255;
      }
    }
    ga.putImageData(ia, 0, 0); gb.putImageData(ib, 0, 0);
    return [ca, cb];
  }
  function tex(canvas, srgb) {
    const t = new THREE.CanvasTexture(canvas);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
    return own(t);
  }
  const sphereGeo = (r) => own(new THREE.SphereGeometry(r, hq ? 72 : 40, hq ? 48 : 28));
  // tilted orbit pair: outer holds the plane (incl, node), inner spins about Y
  function orbit(parent, incl, node) {
    const outer = new THREE.Group(), inner = new THREE.Group();
    outer.rotation.x = incl; outer.rotation.z = node;
    outer.add(inner); parent.add(outer);
    return { outer, inner };
  }
  function dispose(group) {
    for (let i = 0; i < res.length; i++) if (res[i] && res[i].dispose) res[i].dispose();
    res.length = 0;
    if (group) group.clear();
  }
  return { hq, light, lt, own, col, rgb, hex, ramp, toward, field, pxPair, tex, sphereGeo, orbit, dispose };
}

/* ======================================================================
   overview: storm-banded giant, gauge arc with tick marks, needle moon
   ====================================================================== */
function buildOverview(THREE, ctx) {
  const K = kit(THREE, ctx), rng = ctx.rng(101), P = ctx.palette, lt = K.lt;
  const R = 0.6;
  const deep = K.rgb(K.col(P.accent, -8, 0.95, lt(0.26)));
  const ember = K.rgb(K.col(P.accent, 0, 1, lt(0.48)));
  const amber = K.rgb(K.col(P.accent, 30, 0.9, lt(0.6)));
  const cream = K.rgb(K.col(P.accent, 10, 0.3, lt(0.82)));
  const stops = [deep, ember, amber, cream];
  const f1 = K.field(rng, 4, 3, 2.5), f2 = K.field(rng, 6, 12, 14);
  // storm eyes: swirl the lookup around each centre, stronger in the core
  const storms = [{ u: 0.28, v: 0.6, r: 0.13, k: 4.2 }, { u: 0.74, v: 0.34, r: 0.08, k: -3.4 }, { u: 0.52, v: 0.78, r: 0.06, k: 3 }];
  const [cMap, cBump] = K.pxPair((u, v, o) => {
    let uu = u, vv = v, st = 0;
    for (let i = 0; i < storms.length; i++) {
      const s = storms[i];
      let dx = u - s.u; dx -= Math.round(dx); dx *= 2;
      const dy = v - s.v, f = Math.exp(-(dx * dx + dy * dy) / (s.r * s.r)), a = f * s.k;
      const ca = Math.cos(a), sa = Math.sin(a);
      vv += (dx * sa + dy * ca - dy) * 0.9; uu += (dx * ca - dy * sa - dx) * 0.5;
      if (f > st) st = f;
    }
    const bands = 0.5 + 0.5 * Math.sin(TAU * (vv * 3.6 + 0.16 * f1(uu, vv)));
    const grain = f2(uu, vv);
    const t = clamp(bands + 0.1 * grain, 0, 1);
    K.ramp(stops, t, o);
    K.toward(o, cream, st * 0.5);
    const pole = 1 - 0.28 * Math.pow(Math.abs(v - 0.5) * 2, 3);
    o[0] *= pole; o[1] *= pole; o[2] *= pole;
    return 0.15 + 0.5 * t + 0.35 * st + 0.08 * grain;
  });
  const map = K.tex(cMap, true), bump = K.tex(cBump, false);

  const group = new THREE.Group();
  const bodyMat = K.own(new THREE.MeshStandardMaterial({
    map, bumpMap: bump, bumpScale: 2, roughness: 0.62, metalness: 0,
    emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.03
  }));
  const body = new THREE.Mesh(K.sphereGeo(R), bodyMat);
  group.add(body);

  // gauge: dim track, lit arc, tick marks (270 degrees, gap at the front)
  const gTrack = K.col(P.ink, 0, 0.4, lt(0.5)), gLit = K.col(P.accent2, 0, 1, 0.66);
  const start = -Math.PI / 4, len = Math.PI * 1.5, litFrac = 0.72;
  const trackGeo = K.own(new THREE.RingGeometry(0.82, 0.852, K.hq ? 96 : 56, 1, start, len));
  const litGeo = K.own(new THREE.RingGeometry(0.82, 0.852, K.hq ? 72 : 40, 1, start, len * litFrac));
  trackGeo.rotateX(-Math.PI / 2); litGeo.rotateX(-Math.PI / 2);
  const trackMat = K.own(new THREE.MeshStandardMaterial({
    color: gTrack, emissive: gTrack, emissiveIntensity: 0.5, transparent: true, opacity: 0.5, side: THREE.DoubleSide, roughness: 0.6, depthWrite: false
  }));
  const litMat = K.own(new THREE.MeshStandardMaterial({
    color: gLit, emissive: gLit, emissiveIntensity: 0.9, side: THREE.DoubleSide, roughness: 0.4
  }));
  const track = new THREE.Mesh(trackGeo, trackMat), lit = new THREE.Mesh(litGeo, litMat);
  group.add(track, lit);

  const TICKS = K.hq ? 54 : 36, litCount = Math.round(TICKS * litFrac);
  const tickGeo = K.own(new THREE.BoxGeometry(0.04, 0.012, 0.008));
  const tickLitMat = K.own(new THREE.MeshStandardMaterial({ color: gLit, emissive: gLit, emissiveIntensity: 0.9, roughness: 0.4 }));
  const tickDimMat = K.own(new THREE.MeshStandardMaterial({ color: gTrack, emissive: gTrack, emissiveIntensity: 0.35, roughness: 0.6 }));
  const ticksLit = K.own(new THREE.InstancedMesh(tickGeo, tickLitMat, litCount));
  const ticksDim = K.own(new THREE.InstancedMesh(tickGeo, tickDimMat, TICKS - litCount));
  const dummy = new THREE.Object3D();
  for (let i = 0; i < TICKS; i++) {
    const a = start + (len * i) / (TICKS - 1), major = i % 6 === 0;
    dummy.position.set(0.905 * Math.cos(a), 0, -0.905 * Math.sin(a));
    dummy.rotation.set(0, a, 0);
    dummy.scale.set(major ? 1.6 : 1, 1, major ? 1.3 : 1);
    dummy.updateMatrix();
    if (i < litCount) ticksLit.setMatrixAt(i, dummy.matrix); else ticksDim.setMatrixAt(i - litCount, dummy.matrix);
  }
  group.add(ticksLit, ticksDim);

  // needle moon: a slim cone on an inclined orbit, pointing along its motion
  const needleCol = K.col(P.accent2, 0, 1, 0.78);
  const needleGeo = K.own(new THREE.ConeGeometry(0.032, 0.24, 12, 1));
  const needleMat = K.own(new THREE.MeshStandardMaterial({ color: needleCol, emissive: needleCol, emissiveIntensity: 0.6, roughness: 0.35, metalness: 0.2 }));
  const needle = new THREE.Mesh(needleGeo, needleMat);
  needle.position.x = 0.97; needle.rotation.x = -Math.PI / 2;
  const orb = K.orbit(group, 0.5, 0.4);
  orb.inner.add(needle);

  let ang = 1.2, drift = 0;
  const acc = K.hex(K.col(P.accent, 22, 0.9, 0.62));
  return {
    group, radius: 1, tilt: 0.38, spin: 0.16,
    atmosphere: { color: acc, strength: 0.5 },
    update(dt, t, s) {
      const mv = s.reducedMotion ? 0 : 1;
      ang += dt * mv * (0.55 + 0.9 * s.selected);
      orb.inner.rotation.y = ang;
      drift += dt * mv * 0.004;
      map.offset.x = drift; bump.offset.x = drift;
      const e = 0.55 + 0.9 * s.selected + 0.15 * s.hover;
      litMat.emissiveIntensity = e; tickLitMat.emissiveIntensity = e;
      needleMat.emissiveIntensity = 0.5 + 0.9 * s.selected;
      trackMat.opacity = 0.4 + 0.2 * s.selected;
      bodyMat.emissiveIntensity = 0.03 + 0.14 * s.selected + 0.03 * s.hover;
    },
    dispose() { K.dispose(group); }
  };
}

/* ======================================================================
   invoices: stacked sedimentary pages, a crease, tilting paper-sheet moons
   ====================================================================== */
function buildInvoices(THREE, ctx) {
  const K = kit(THREE, ctx), rng = ctx.rng(202), P = ctx.palette, lt = K.lt;
  const R = 0.62;
  const paper = K.rgb(K.col(P.accent, 12, 0.22, lt(0.88)));
  const ash = K.rgb(K.col(P.ink, 0, 0.35, lt(0.58)));
  const tan = K.rgb(K.col(P.accent, -10, 0.55, lt(0.7)));
  const rust = K.rgb(K.col(P.accent, 0, 0.8, lt(0.42)));
  const ember = K.rgb(K.col(P.accent, -6, 1, lt(0.3)));
  // layers: random thickness, paper-heavy palette, each with its own terrace height
  const layers = [];
  for (let y = 0; y < 1.12;) {
    const r = rng(), th = 0.025 + rng() * 0.055;
    const c = r < 0.34 ? paper : r < 0.58 ? ash : r < 0.84 ? tan : r < 0.95 ? rust : ember;
    layers.push({ y0: y, y1: y + th, c, h: 0.25 + rng() * 0.55 });
    y += th;
  }
  const f1 = K.field(rng, 3, 3, 2), f2 = K.field(rng, 6, 14, 18);
  const tmp = [0, 0, 0];
  const [cMap, cBump] = K.pxPair((u, v, o) => {
    const vv = v + 0.025 * Math.sin(TAU * u + 0.7) + 0.014 * f1(u, v);   // gentle dip
    let L = layers[layers.length - 1];
    for (let i = 0; i < layers.length; i++) if (vv < layers[i].y1) { L = layers[i]; break; }
    const frac = clamp((vv - L.y0) / (L.y1 - L.y0), 0, 1);
    const grain = f2(u, vv) * 0.06;
    let k = 0.94 + grain;
    if (frac < 0.12) k *= 0.8;            // shadow where one page meets the next
    else if (frac > 0.88) k *= 1.07;      // lifted page edge
    o[0] = L.c[0] * k; o[1] = L.c[1] * k; o[2] = L.c[2] * k;
    // the crease: a soft valley with a shadow on its lower lip
    const cy = 0.62 + 0.07 * Math.sin(TAU * u + 2), d = v - cy, ad = Math.abs(d);
    let crease = 0;
    if (ad < 0.016) {
      crease = 1 - ad / 0.016;
      const m = 0.72 + 0.28 * (1 - crease);
      o[0] *= m; o[1] *= m; o[2] *= m;
    } else if (d > 0 && d < 0.05) {
      const m = 1 - 0.18 * (1 - d / 0.05);
      o[0] *= m; o[1] *= m; o[2] *= m;
    }
    tmp[0] = L.h;
    return 0.1 + 0.6 * L.h + 0.22 * frac - 0.35 * crease;
  });
  const map = K.tex(cMap, true), bump = K.tex(cBump, false);

  const group = new THREE.Group();
  const bodyMat = K.own(new THREE.MeshStandardMaterial({
    map, bumpMap: bump, bumpScale: 3.5, roughness: 0.88, metalness: 0,
    emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.02
  }));
  group.add(new THREE.Mesh(K.sphereGeo(R), bodyMat));

  const sheetGeo = K.own(new THREE.BoxGeometry(0.24, 0.008, 0.17));
  const cSheet = K.col(P.accent, 12, 0.2, lt(0.9)), cAsh = K.col(P.ink, 0, 0.3, lt(0.66));
  const sheetMats = [
    K.own(new THREE.MeshStandardMaterial({ color: cSheet, emissive: cSheet, emissiveIntensity: 0.06, roughness: 0.9 })),
    K.own(new THREE.MeshStandardMaterial({ color: cAsh, emissive: cAsh, emissiveIntensity: 0.06, roughness: 0.9 }))
  ];
  const defs = [
    { r: 0.84, incl: 0.35, node: 0.2, ph: 0.0, sp: 0.5, m: 0 },
    { r: 0.88, incl: -0.45, node: 1.9, ph: 2.1, sp: 0.38, m: 1 },
    { r: 0.8, incl: 0.15, node: 3.6, ph: 4.2, sp: 0.62, m: 0 }
  ];
  const sheets = defs.map((d) => {
    const o = K.orbit(group, d.incl, d.node), mesh = new THREE.Mesh(sheetGeo, sheetMats[d.m]);
    mesh.position.x = d.r; o.inner.add(mesh);
    return { o, mesh, a: d.ph, sp: d.sp, ph: d.ph };
  });

  const atm = K.hex(K.col(P.accent, 14, 0.4, 0.8));
  return {
    group, radius: 1, tilt: 0.24, spin: 0.11,
    atmosphere: { color: atm, strength: 0.3 },
    update(dt, t, s) {
      const mv = s.reducedMotion ? 0 : 1;
      for (let i = 0; i < sheets.length; i++) {
        const h = sheets[i];
        h.a += dt * mv * h.sp * (1 + 1.5 * s.selected);
        h.o.inner.rotation.y = h.a;
        h.mesh.rotation.x = 0.5 * Math.sin(h.a * 1.5 + h.ph);
        h.mesh.rotation.z = 0.6 * Math.sin(h.a * 1.1 + h.ph * 2);
      }
      const e = 0.04 + 0.16 * s.selected + 0.03 * s.hover;
      bodyMat.emissiveIntensity = e * 0.5;
      sheetMats[0].emissiveIntensity = 0.06 + 0.25 * s.selected;
      sheetMats[1].emissiveIntensity = 0.06 + 0.25 * s.selected;
    },
    dispose() { K.dispose(group); }
  };
}

/* ======================================================================
   add: clean dusky world, glowing "+" and light-grid, satellites that appear
   ====================================================================== */
function buildAdd(THREE, ctx) {
  const K = kit(THREE, ctx), rng = ctx.rng(303), P = ctx.palette, lt = K.lt;
  const R = 0.58;
  const c1 = K.rgb(K.col(P.accent, -14, 0.8, lt(0.32)));
  const c2 = K.rgb(K.col(P.accent, 8, 0.75, lt(0.45)));
  const c3 = K.rgb(K.col(P.accent, 18, 0.5, lt(0.54)));
  const stops = [c1, c2, c3];
  const f1 = K.field(rng, 3, 2, 2);
  const plusLon = [0.25, 0.75];
  const [cMap, cEm] = K.pxPair((u, v, o) => {
    // soft, smooth bands: no craters, no flat caps
    const t = 0.5 + 0.5 * Math.sin(TAU * (v * 2.2 + 0.1 * f1(u, v)));
    K.ramp(stops, t * (0.85 + 0.15 * v), o);
    const pole = 1 - 0.22 * Math.pow(Math.abs(v - 0.5) * 2, 3);
    o[0] *= pole; o[1] *= pole; o[2] *= pole;
    // emissive: a plus (square on the sphere: u spans 360 degrees, v 180) over a faint grid
    let g = 0;
    const gu = Math.abs(((u * 12) % 1 + 1) % 1 - 0.5), gv = Math.abs(((v * 6) % 1 + 1) % 1 - 0.5);
    if (gu > 0.485 || gv > 0.47) g = 0.1;
    const L = 0.17, th = 0.034;
    for (let i = 0; i < plusLon.length; i++) {
      let dx = u - plusLon[i]; dx -= Math.round(dx); dx *= 2;
      const dy = v - 0.5, ax = Math.abs(dx), ay = Math.abs(dy);
      const armH = (1 - sstep(th * 0.6, th, ay)) * (1 - sstep(L * 0.8, L, ax));
      const armV = (1 - sstep(th * 0.6, th, ax)) * (1 - sstep(L * 0.8, L, ay));
      const arm = Math.max(armH, armV);
      const halo = 0.28 * Math.exp(-(Math.min(ax, ay) * Math.min(ax, ay)) / (th * th * 6)) * (1 - sstep(L, L * 1.4, Math.max(ax, ay)));
      g = Math.max(g, arm, halo);
      g += 0.12 * Math.exp(-(dx * dx + dy * dy) / 0.05) * (gu > 0.485 || gv > 0.47 ? 1 : 0);
    }
    return g;
  });
  const map = K.tex(cMap, true), emap = K.tex(cEm, true);

  const glow = K.col(P.accent2, 6, 1, 0.7);
  const group = new THREE.Group();
  const bodyMat = K.own(new THREE.MeshStandardMaterial({
    map, roughness: 0.7, metalness: 0.05, emissive: glow, emissiveMap: emap, emissiveIntensity: 0.3
  }));
  group.add(new THREE.Mesh(K.sphereGeo(R), bodyMat));

  const satGeo = K.own(new THREE.SphereGeometry(1, K.hq ? 20 : 12, K.hq ? 14 : 8));
  const sCol = K.col(P.accent2, 0, 0.9, 0.74);
  const defs = [
    { r: 0.78, s: 0.062, incl: 0.3, node: 0.5, ph: 0.0, sp: 0.55, cy: 0.0 },
    { r: 0.88, s: 0.05, incl: -0.55, node: 2.2, ph: 2.4, sp: 0.4, cy: 0.33 },
    { r: 0.95, s: 0.04, incl: 0.8, node: 4.0, ph: 4.4, sp: 0.3, cy: 0.66 }
  ];
  const ringCol = K.col(P.ink, 0, 0.3, lt(0.6));
  const ringMat = K.own(new THREE.MeshStandardMaterial({
    color: ringCol, emissive: ringCol, emissiveIntensity: 0.35, transparent: true, opacity: 0.35, roughness: 0.7, depthWrite: false
  }));
  const sats = defs.map((d) => {
    const o = K.orbit(group, d.incl, d.node);
    const ringGeo = K.own(new THREE.TorusGeometry(d.r, 0.004, K.hq ? 5 : 4, K.hq ? 64 : 36));
    ringGeo.rotateX(Math.PI / 2);
    o.outer.add(new THREE.Mesh(ringGeo, ringMat));
    const mat = K.own(new THREE.MeshStandardMaterial({ color: sCol, emissive: sCol, emissiveIntensity: 0.4, roughness: 0.45 }));
    const mesh = new THREE.Mesh(satGeo, mat);
    mesh.position.x = d.r; mesh.scale.setScalar(d.s);
    o.inner.add(mesh);
    return { o, mesh, mat, a: d.ph, d };
  });

  const atm = K.hex(K.col(P.accent, -10, 0.8, 0.6));
  return {
    group, radius: 1, tilt: 0.3, spin: 0.3,
    atmosphere: { color: atm, strength: 0.45 },
    update(dt, t, s) {
      const mv = s.reducedMotion ? 0 : 1;
      const pulse = s.reducedMotion ? 0 : 0.5 + 0.5 * Math.sin(t * 2.4);
      bodyMat.emissiveIntensity = 0.28 + s.selected * (0.75 + 0.25 * pulse) + 0.1 * s.hover;
      for (let i = 0; i < sats.length; i++) {
        const q = sats[i], d = q.d;
        q.a += dt * mv * d.sp * (1 + 1.2 * s.selected);
        q.o.inner.rotation.y = q.a;
        // each satellite is "added" in turn: grows in with an overshoot, holds, then leaves
        let pop = 1, flash = 0;
        if (!s.reducedMotion) {
          const c = (t * 0.1 + d.cy) % 1;
          const grow = sstep(0.02, 0.16, c), leave = 1 - sstep(0.88, 0.98, c);
          const x = clamp((c - 0.02) / 0.14, 0, 1);
          const back = 1 + 0.35 * Math.sin(x * Math.PI) * (1 - x);
          pop = grow * leave * back;
          flash = Math.max(0, 1 - Math.abs(c - 0.1) / 0.08);
        }
        q.mesh.scale.setScalar(Math.max(0.0001, d.s * pop));
        q.mat.emissiveIntensity = 0.4 + 0.6 * s.selected + 1.2 * flash;
      }
      ringMat.opacity = 0.3 + 0.2 * s.selected;
    },
    dispose() { K.dispose(group); }
  };
}

/* ======================================================================
   insights: banded giant ringed by a radial bar chart, thin axis rings
   ====================================================================== */
function buildInsights(THREE, ctx) {
  const K = kit(THREE, ctx), rng = ctx.rng(404), P = ctx.palette, lt = K.lt;
  const R = 0.54;
  const a1 = K.rgb(K.col(P.accent, 6, 0.55, lt(0.8)));
  const a2 = K.rgb(K.col(P.accent, 0, 0.75, lt(0.6)));
  const a3 = K.rgb(K.col(P.accent, -14, 0.6, lt(0.46)));
  const a4 = K.rgb(K.col(P.ink, 0, 0.25, lt(0.36)));
  const stops = [a1, a2, a3, a4];
  const f1 = K.field(rng, 4, 3, 2.5), f2 = K.field(rng, 5, 10, 12);
  const [cMap, cBump] = K.pxPair((u, v, o) => {
    const w = f1(u, v);
    const b = 0.5 + 0.5 * Math.sin(TAU * (v * 4.5 + 0.14 * w));
    const fine = f2(u, v);
    const t = clamp(0.2 + 0.62 * b + 0.07 * fine + 0.1 * (0.5 + 0.5 * Math.sin(TAU * (v * 11 + 0.3 * w))) * 0.5, 0, 1);
    K.ramp(stops, 1 - t, o);
    const pole = 1 - 0.25 * Math.pow(Math.abs(v - 0.5) * 2, 3);
    o[0] *= pole; o[1] *= pole; o[2] *= pole;
    return 0.2 + 0.5 * b + 0.1 * fine;
  });
  const map = K.tex(cMap, true), bump = K.tex(cBump, false);

  const group = new THREE.Group();
  const bodyMat = K.own(new THREE.MeshStandardMaterial({
    map, bumpMap: bump, bumpScale: 1.5, roughness: 0.68, metalness: 0,
    emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.03
  }));
  group.add(new THREE.Mesh(K.sphereGeo(R), bodyMat));

  // ---- the bar ring: one merged geometry of sector prisms ----
  const N = K.hq ? 40 : 28, SUB = K.hq ? 3 : 2, r0 = 0.72, yy = 0.018;
  const heights = [];
  for (let i = 0; i < N; i++) {
    const trend = 0.5 + 0.28 * Math.sin(i * 0.5 + 1) + 0.12 * Math.sin(i * 1.3);
    heights.push(clamp(trend + (rng() - 0.5) * 0.3, 0.12, 1));
  }
  const lo = K.col(P.accent, -10, 0.9, lt(0.36)), mid = K.col(P.accent, 4, 0.9, lt(0.55)), hi = K.col(P.accent, 14, 0.5, lt(0.86));
  const pos = [], nor = [], colr = [];
  const tc = new THREE.Color();
  function face(v, n, c, fn) {   // 4 verts, 4 normals, winding chosen from the face normal
    const ax = v[1][0] - v[0][0], ay = v[1][1] - v[0][1], az = v[1][2] - v[0][2];
    const bx = v[2][0] - v[0][0], by = v[2][1] - v[0][1], bz = v[2][2] - v[0][2];
    const dot = (ay * bz - az * by) * fn[0] + (az * bx - ax * bz) * fn[1] + (ax * by - ay * bx) * fn[2];
    const order = dot >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    for (let k = 0; k < 6; k++) {
      const i = order[k];
      pos.push(v[i][0], v[i][1], v[i][2]); nor.push(n[i][0], n[i][1], n[i][2]); colr.push(c.r, c.g, c.b);
    }
  }
  const step = TAU / N, gap = step * 0.2;
  for (let i = 0; i < N; i++) {
    const h = heights[i], r1 = r0 + 0.04 + h * 0.22;
    if (h < 0.5) tc.copy(lo).lerp(mid, h / 0.5); else tc.copy(mid).lerp(hi, (h - 0.5) / 0.5);
    if (i % 7 === 3) tc.copy(hi);    // a few highlighted bars
    const c = tc.clone();
    const a0 = i * step + gap / 2, a1b = (i + 1) * step - gap / 2;
    for (let k = 0; k < SUB; k++) {
      const s0 = a0 + ((a1b - a0) * k) / SUB, s1 = a0 + ((a1b - a0) * (k + 1)) / SUB;
      const c0 = Math.cos(s0), n0 = Math.sin(s0), c1 = Math.cos(s1), n1 = Math.sin(s1);
      const up = [0, 1, 0], dn = [0, -1, 0];
      face([[r0 * c0, yy, r0 * n0], [r1 * c0, yy, r1 * n0], [r1 * c1, yy, r1 * n1], [r0 * c1, yy, r0 * n1]], [up, up, up, up], c, up);
      face([[r0 * c0, -yy, r0 * n0], [r1 * c0, -yy, r1 * n0], [r1 * c1, -yy, r1 * n1], [r0 * c1, -yy, r0 * n1]], [dn, dn, dn, dn], c, dn);
      const o0 = [c0, 0, n0], o1 = [c1, 0, n1], i0 = [-c0, 0, -n0], i1 = [-c1, 0, -n1];
      const mc = Math.cos((s0 + s1) / 2), mn = Math.sin((s0 + s1) / 2);
      face([[r1 * c0, -yy, r1 * n0], [r1 * c1, -yy, r1 * n1], [r1 * c1, yy, r1 * n1], [r1 * c0, yy, r1 * n0]], [o0, o1, o1, o0], c, [mc, 0, mn]);
      face([[r0 * c0, -yy, r0 * n0], [r0 * c1, -yy, r0 * n1], [r0 * c1, yy, r0 * n1], [r0 * c0, yy, r0 * n0]], [i0, i1, i1, i0], c, [-mc, 0, -mn]);
    }
    const sn = Math.sin(a0), cs = Math.cos(a0), en = Math.sin(a1b), ec = Math.cos(a1b);
    const t0 = [sn, 0, -cs], t1 = [-en, 0, ec];      // tangents; caps face away from the bar
    face([[r0 * cs, -yy, r0 * sn], [r1 * cs, -yy, r1 * sn], [r1 * cs, yy, r1 * sn], [r0 * cs, yy, r0 * sn]], [t0, t0, t0, t0], c, t0);
    face([[r0 * ec, -yy, r0 * en], [r1 * ec, -yy, r1 * en], [r1 * ec, yy, r1 * en], [r0 * ec, yy, r0 * en]], [t1, t1, t1, t1], c, t1);
  }
  const barGeo = K.own(new THREE.BufferGeometry());
  barGeo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  barGeo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  barGeo.setAttribute("color", new THREE.Float32BufferAttribute(colr, 3));
  barGeo.computeBoundingSphere();
  const barMat = K.own(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.5, metalness: 0.15, emissive: K.col(P.accent, 0, 1, 0.5), emissiveIntensity: 0.05
  }));
  const bars = new THREE.Mesh(barGeo, barMat);
  group.add(bars);

  // axis rings: the baseline under the bars and a faint 100% line
  const axisCol = K.col(P.ink, 0, 0.3, lt(0.78));
  const axisMat = K.own(new THREE.MeshStandardMaterial({ color: axisCol, emissive: axisCol, emissiveIntensity: 0.35, roughness: 0.5 }));
  const base = K.own(new THREE.TorusGeometry(r0 - 0.015, 0.005, 5, K.hq ? 96 : 56));
  const top = K.own(new THREE.TorusGeometry(r0 + 0.27, 0.0025, 4, K.hq ? 96 : 56));
  base.rotateX(Math.PI / 2); top.rotateX(Math.PI / 2);
  const baseRing = new THREE.Mesh(base, axisMat), topRing = new THREE.Mesh(top, axisMat);
  group.add(baseRing, topRing);

  const atm = K.hex(K.col(P.accent, 4, 0.7, 0.72));
  return {
    group, radius: 1, tilt: 0.5, spin: 0.14,
    atmosphere: { color: atm, strength: 0.35 },
    update(dt, t, s) {
      const mv = s.reducedMotion ? 0 : 1;
      // the chart ring turns against the planet, faster when selected
      const w = dt * mv * (0.06 + 0.3 * s.selected);
      bars.rotation.y -= w; baseRing.rotation.y -= w; topRing.rotation.y -= w;
      barMat.emissiveIntensity = 0.05 + 0.4 * s.selected + 0.05 * s.hover;
      axisMat.emissiveIntensity = 0.35 + 0.5 * s.selected;
      bodyMat.emissiveIntensity = 0.03 + 0.12 * s.selected + 0.03 * s.hover;
    },
    dispose() { K.dispose(group); }
  };
}

export const models = {
  overview: buildOverview,
  invoices: buildInvoices,
  add: buildAdd,
  insights: buildInsights
};
