/* ==========================================================================
   Orbix venom mask.

   One file, two roles:
   - As a CSS Paint Worklet (CSS.paintWorklet.addModule) it registers
     paint(venom), used as the mask of ::view-transition-old(root).
   - As a plain <script> it exposes window.OrbixVenom so theme.js can draw
     the same shape into a canvas on browsers without Paint Worklets.

   The mask is an arrival-time field t(x, y) in [0, 1]: when the new theme
   reaches each point. At progress T the area where t < T is revealed (the
   old snapshot is painted only where t >= T). The field is built once per
   transition (seed + size + origin) and cached; each frame only thresholds it.

   t = normalised distance from the toggle
     + domain-warped fractal noise          (uneven, oozing front)
     - downward gravity with drip fingers   (heavy, drips fall faster)
     - ridge-noise tendrils                 (thin runs that race ahead, merge)
     min secondary buds near the origin     (blobs that bud off and join)
   then rescaled to [0, 1] so T = 1 always swallows the last pockets.
   ========================================================================== */
(function () {
"use strict";


/* ---------- Seeded random + value noise ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise(seed) {
  const rand = mulberry32(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = rand(); }
  for (let i = 255; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];

  // Smooth 2D value noise in [0, 1]
  function noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const a = vals[perm[perm[X] + Y]];
    const b = vals[perm[perm[X + 1] + Y]];
    const c = vals[perm[perm[X] + Y + 1]];
    const d = vals[perm[perm[X + 1] + Y + 1]];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  // Fractal noise, 4 octaves, normalised to about [0, 1]
  function fbm(x, y) {
    let sum = 0, amp = 0.5, freq = 1;
    for (let o = 0; o < 4; o++) {
      sum += amp * noise(x * freq, y * freq);
      freq *= 2.03; amp *= 0.5;
    }
    return sum / 0.9375;
  }
  // Ridge noise: sharp crests along the zero line of the noise
  function ridge(x, y) {
    return 1 - Math.abs(noise(x, y) * 2 - 1);
  }
  return { noise, fbm, ridge, rand };
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/* ---------- Field: arrival time per grid point ---------- */
function buildField(width, height, cell, ox, oy, seed) {
  const cols = Math.ceil(width / cell) + 1;
  const rows = Math.ceil(height / cell) + 1;
  const t = new Float32Array(cols * rows);
  const n = makeNoise(seed);
  const rand = n.rand;

  // Distance to the farthest corner normalises the plain radial term
  const maxD = Math.max(
    Math.hypot(ox, oy), Math.hypot(width - ox, oy),
    Math.hypot(ox, height - oy), Math.hypot(width - ox, height - oy)
  ) || 1;
  const scale = Math.max(width, height) / 3.2;   // noise feature size, in px
  const off = [rand() * 100, rand() * 100, rand() * 100, rand() * 100, rand() * 100, rand() * 100];

  // Secondary buds that start a little later near the origin
  const buds = [];
  const budCount = 3 + ((rand() * 3) | 0);
  for (let b = 0; b < budCount; b++) {
    const ang = Math.PI * (0.15 + rand() * 0.95);          // mostly below / beside
    const dist = maxD * (0.08 + rand() * 0.2);
    buds.push({
      x: ox + Math.cos(ang) * dist * (rand() < 0.5 ? -1 : 1),
      y: oy + Math.sin(ang) * dist,
      delay: 0.07 + rand() * 0.12,
    });
  }

  let tMin = Infinity, tMax = -Infinity;
  for (let j = 0; j < rows; j++) {
    const y = j * cell;
    for (let i = 0; i < cols; i++) {
      const x = i * cell;
      const nx = x / scale, ny = y / scale;

      // Domain warp: displace the lookup by another noise field
      const qx = n.fbm(nx + off[0], ny + off[1]);
      const qy = n.fbm(nx + off[2], ny + off[3]);
      const warped = n.fbm(nx + 1.9 * qx, ny + 1.9 * qy);

      // Every term scales the distance (never subtracts from it), so the
      // origin is always the first point reached and nothing appears ahead
      // of the front out of nowhere.
      const d = Math.hypot(x - ox, y - oy) / maxD;

      // Uneven front; kept round for the first moments so it starts as a bead
      const ooze = 1 + (warped - 0.5) * 1.1 * smoothstep(0.0, 0.12, d);

      // Gravity: below the origin travels faster, drip fingers faster still
      const below = Math.max(0, y - oy) / (height || 1);
      const finger = Math.pow(n.ridge(x / (scale * 0.22) + off[4], off[5]), 4);
      const gravity = 1 - Math.min(0.62, below * (0.28 + 0.6 * finger));

      // Tendrils: thin ridges in warped space race ahead of the front
      const r = n.ridge(nx * 2.4 + qx * 1.5, ny * 2.4 + qy * 1.5);
      const tendril = 1 - 0.32 * Math.pow(r, 10) * smoothstep(0.04, 0.3, d);

      let v = d * ooze * gravity * tendril;

      // Buds merge in as their own small spreading drops
      for (let b = 0; b < buds.length; b++) {
        const bd = buds[b];
        const bdist = Math.hypot(x - bd.x, y - bd.y) / maxD;
        const bt = bd.delay + bdist * 1.25 * (1 + (warped - 0.5) * 0.6) * gravity;
        if (bt < v) v = bt;
      }

      t[j * cols + i] = v;
      if (v < tMin) tMin = v;
      if (v > tMax) tMax = v;
    }
  }

  // Rescale so the earliest point is 0 and the last pocket is exactly 1
  const span = tMax - tMin || 1;
  for (let k = 0; k < t.length; k++) t[k] = (t[k] - tMin) / span;

  // Equalise pacing: remap t through its own cumulative distribution so the
  // revealed area at progress T is about T. Monotonic, so every intermediate
  // shape is unchanged; only timing moves, and the easing curve sets the pace.
  const BINS = 256;
  const hist = new Float32Array(BINS + 1);
  for (let k = 0; k < t.length; k++) hist[Math.min(BINS - 1, (t[k] * BINS) | 0) + 1]++;
  for (let b = 1; b <= BINS; b++) hist[b] += hist[b - 1];
  const total = hist[BINS] || 1;
  for (let k = 0; k < t.length; k++) {
    const pos = t[k] * BINS;
    const b = Math.min(BINS - 1, pos | 0);
    const frac = pos - b;                       // interpolate inside the bin
    t[k] = (hist[b] + (hist[b + 1] - hist[b]) * frac) / total;
  }

  return { t, cols, rows, cell, width, height };
}

/* ---------- Draw: paint the OLD theme where it has not been reached ---------- */
const EDGE = 0.05; // width of the gooey edge, in arrival-time units

function drawMask(ctx, field, progress) {
  const { t, cols, rows, cell, width, height } = field;
  ctx.fillStyle = "#000";
  if (progress <= 0) { ctx.fillRect(0, 0, width, height); return; }
  if (progress >= 1) return; // fully revealed: paint nothing

  const half = cell / 2;
  const fullR = cell * 0.72;  // a full-size dot covers its cell
  ctx.beginPath();
  for (let j = 0; j < rows; j++) {
    const y = j * cell;
    let runStart = -1;
    for (let i = 0; i <= cols; i++) {
      const a = i < cols ? (t[j * cols + i] - progress) / EDGE : -1;
      if (a >= 1) {
        if (runStart < 0) runStart = i;     // extend a run of solid cells
        continue;
      }
      if (runStart >= 0) {                 // close the run as one rectangle
        ctx.rect(runStart * cell - half, y - half, (i - runStart) * cell + 0.5, cell + 0.5);
        runStart = -1;
      }
      if (a > 0 && i < cols) {             // edge band: shrinking beads = goo
        const r = fullR * Math.sqrt(a);
        const x = i * cell;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
    }
  }
  ctx.fill();
}

function cellSize(width, height) {
  return Math.max(7, Math.min(16, Math.round(Math.sqrt((width * height) / 11000))));
}

/* ---------- Role 1: CSS Paint Worklet ---------- */
if (typeof registerPaint === "function") {
  const cache = new Map(); // a few fields per worklet scope

  const num = (v, fallback) => {
    if (v == null) return fallback;
    if (typeof v.value === "number") return v.value;      // registered <number>
    const f = parseFloat(String(v));
    return Number.isFinite(f) ? f : fallback;
  };

  registerPaint("venom", class {
    static get inputProperties() {
      return ["--venom-progress", "--venom-x", "--venom-y", "--venom-seed"];
    }
    paint(ctx, size, props) {
      const w = Math.ceil(size.width), h = Math.ceil(size.height);
      const progress = num(props.get("--venom-progress"), 0);
      const ox = num(props.get("--venom-x"), w - 40);
      const oy = num(props.get("--venom-y"), 32);
      const seed = num(props.get("--venom-seed"), 1) | 0;

      const key = seed + "|" + w + "|" + h + "|" + Math.round(ox) + "|" + Math.round(oy);
      let field = cache.get(key);
      if (!field) {
        field = buildField(w, h, cellSize(w, h), ox, oy, seed);
        cache.clear();           // only the running transition is worth keeping
        cache.set(key, field);
      }
      drawMask(ctx, field, progress);
    }
  });
} else if (typeof window !== "undefined") {
  /* ---------- Role 2: shared helpers for the canvas fallback ---------- */
  window.OrbixVenom = { buildField, drawMask, cellSize };
}
})();
