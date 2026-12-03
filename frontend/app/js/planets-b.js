// Coordinates are in wheel model space. The opaque globe stays at the origin.
const TAU = Math.PI * 2;
const clamp01 = value => Math.max(0, Math.min(1, value));

function finishes(THREE, ctx) {
  const { accent, accent2, ink, surface } = ctx.palette;
  const dark = ctx.theme === "dark";
  function tone(base, degrees, saturation, lightness) {
    const hsl = new THREE.Color(base).getHSL({}, THREE.SRGBColorSpace);
    return new THREE.Color().setHSL(hsl.h + degrees / 360, hsl.s * saturation,
      clamp01(lightness + (dark ? 0.035 : -0.035)), THREE.SRGBColorSpace);
  }
  return {
    warm: (degrees, saturation, lightness) => tone(accent, degrees, saturation, lightness),
    gold: tone(accent2, 22, 0.86, 0.64),
    cream: tone(accent, 20, 0.43, 0.87),
    ash: lightness => tone(dark ? ink : surface, 0, 0.38, lightness),
    ember: tone(accent, -9, 0.78, 0.24)
  };
}

// Each build owns its resources, including the instance buffers and anything
// allocated before a failed build. The wheel owns the returned group transform.
function defineModel(design) {
  return function build(THREE, ctx) {
    const group = new THREE.Group();
    const resources = new Set();
    function own(resource) {
      resources.add(resource);
      return resource;
    }
    function dispose() {
      for (const resource of resources) resource.dispose();
      resources.clear();
    }
    function mesh(geometry, material, parent = group) {
      const object = new THREE.Mesh(own(geometry), material);
      parent.add(object);
      return object;
    }
    function metal(options) { return own(new THREE.MeshStandardMaterial(options)); }
    const high = ctx.quality === "high";
    function sphere(radius) {
      return new THREE.SphereGeometry(radius, high ? 48 : 32, high ? 32 : 20);
    }
    function atlas(draw) {
      const canvas = document.createElement("canvas");
      canvas.width = high ? 512 : 256;
      canvas.height = canvas.width / 2;
      const brush = canvas.getContext("2d");
      if (!brush) throw new Error("Planet atlas needs a 2D canvas");
      draw(brush, canvas.width, canvas.height);
      const texture = own(new THREE.CanvasTexture(canvas));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      return texture;
    }
    try {
      const details = design(THREE, ctx, {
        group, own, mesh, metal, sphere, atlas, high, paint: finishes(THREE, ctx)
      });
      return { group, ...details, dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  };
}

function css(color) { return "#" + color.getHexString(); }

// Prepare sRGB bytes once so texture synthesis does no per-texel colour parsing.
function ramp(stops) {
  const bytes = new Uint8Array(256 * 3);
  let interval = 0;
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    while (interval < stops.length - 2 && v > stops[interval + 1][0]) interval++;
    const [start, a] = stops[interval];
    const [end, b] = stops[interval + 1];
    const color = a.clone().lerp(b, (v - start) / (end - start)).convertLinearToSRGB();
    bytes[i * 3] = Math.round(color.r * 255);
    bytes[i * 3 + 1] = Math.round(color.g * 255);
    bytes[i * 3 + 2] = Math.round(color.b * 255);
  }
  return bytes;
}

function putPixel(image, index, colors, value) {
  const k = Math.round(clamp01(value) * 255) * 3;
  image.data[index] = colors[k];
  image.data[index + 1] = colors[k + 1];
  image.data[index + 2] = colors[k + 2];
  image.data[index + 3] = 255;
}

function continents(brush, width, height, paint, random) {
  const colors = ramp([[0, paint.ash(0.13)], [0.46, paint.ash(0.28)],
    [0.5, paint.warm(18, 0.42, 0.44)], [0.56, paint.cream],
    [0.60, paint.warm(10, 0.6, 0.47)], [1, paint.ember]]);
  const image = brush.createImageData(width, height);
  const elevations = new Float32Array(width * height);
  const lonX = new Float32Array(width), lonZ = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    lonX[x] = Math.cos(TAU * (x + 0.5) / width);
    lonZ[x] = Math.sin(TAU * (x + 0.5) / width);
  }
  for (let y = 0; y < height; y++) {
    const polar = Math.PI * (y + 0.5) / height;
    const ny = Math.cos(polar), latitudeRadius = Math.sin(polar);
    for (let x = 0; x < width; x++) {
      const nx = lonX[x] * latitudeRadius, nz = lonZ[x] * latitudeRadius;
      const warp = Math.sin(4 * nx + 3 * nz - ny);
      const shelf = 0.47 + 0.18 * Math.sin(5 * nx + warp + 2 * ny)
        + 0.17 * Math.cos(5 * nz - 3 * ny + warp) + 0.09 * Math.sin(9 * ny + 5 * nx)
        + 0.045 * Math.cos(19 * nz + 13 * nx) + 0.018 * Math.sin(42 * nx - 31 * ny);
      const i = y * width + x;
      elevations[i] = shelf;
      putPixel(image, i * 4, colors, shelf);
    }
  }
  // Opaque RGB holds the terrain. Inverted alpha records only settlements.
  // Place ports on shelves and extend short strings of streetlights.
  const scale = width / 512;
  for (let port = 0; port < 720; port++) {
    const cx = Math.floor(random() * width);
    const cy = Math.floor((0.16 + random() * 0.68) * height);
    const elevation = elevations[cy * width + cx];
    if (elevation < 0.51 || elevation > 0.75) continue;
    const bearing = random() * TAU;
    for (let lamp = 0; lamp < 22; lamp++) {
      const along = (random() - 0.5) * 19 * scale;
      const cross = (random() - 0.5) * 6 * scale;
      const x = (Math.round(cx + along * Math.cos(bearing) - cross * Math.sin(bearing)) + width) % width;
      const y = Math.round(cy + along * Math.sin(bearing) + cross * Math.cos(bearing));
      const i = y * width + x;
      if (elevations[i] < 0.49) continue;
      image.data[i * 4 + 3] = Math.min(image.data[i * 4 + 3], 40 + random() * 90);
    }
  }
  brush.putImageData(image, 0, 0);
}

const payments = defineModel((THREE, ctx, { mesh, metal, atlas, sphere, paint, high }) => {
  const map = atlas((brush, w, h) => continents(brush, w, h, paint, ctx.rng(6301)));
  const ground = metal({ map, bumpMap: map, bumpScale: 0.009, emissiveMap: map,
    emissive: paint.gold, emissiveIntensity: 2, metalness: 0.16, roughness: 0.54 });
  // Reuse the albedo sample. Both the normal and the wheel's sun position are
  // in view space, so the lights follow the real terminator while the body spins.
  ground.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", `
      totalEmissiveRadiance *= 1.0 - sampledDiffuseColor.a;
      #if NUM_POINT_LIGHTS > 0
        vec3 sunDirection = normalize(pointLights[0].position + vViewPosition);
        totalEmissiveRadiance *= 1.0 - smoothstep(-0.25, 0.28, dot(normal, sunDirection));
      #endif
    `);
  };
  mesh(sphere(0.69), ground);
  const bullion = metal({ color: paint.gold, metalness: 0.62, roughness: 0.3,
    emissive: paint.gold, emissiveIntensity: 0.13 });
  const ring = mesh(new THREE.TorusGeometry(0.835, 0.018, high ? 8 : 5, high ? 80 : 48), bullion);
  ring.rotation.set(-1.34, -0.08, 0.26, "ZXY");
  // Turn a single closed profile: flat stamped faces, recessed field, raised lip.
  const coinProfile = [[0, -0.021], [0.086, -0.021], [0.096, -0.027], [0.106, -0.021],
    [0.106, 0.021], [0.096, 0.027], [0.086, 0.019], [0.072, 0.019], [0.068, 0.024], [0, 0.024]];
  const coin = mesh(new THREE.LatheGeometry(coinProfile.map(([x, y]) => new THREE.Vector2(x, y)),
    high ? 36 : 20), bullion);
  coin.position.set(0.74, 0.39, 0.14);
  coin.rotation.set(0.94, 0, -0.32, "ZYX");
  return { radius: 0.69, tilt: -0.15, spin: 0.066,
    atmosphere: { color: css(paint.gold), strength: 0.18 },
    update(dt, t, s) {
      ground.emissiveIntensity = 2 + 2.8 * s.selected + 0.55 * s.hover;
      bullion.emissiveIntensity = 0.13 + 0.22 * s.selected;
      if (!s.reducedMotion) coin.rotation.x += dt * (0.62 + 0.9 * s.selected);
    }
  };
});

function machinePanels(brush, width, height, paint) {
  brush.scale(width / 512, height / 256);
  brush.fillStyle = css(paint.ash(0.38));
  brush.fillRect(0, 0, 512, 256);
  const plates = [0.72, 0.78, 0.69, 0.75].map(l => css(paint.ash(l)));
  const highlight = css(paint.cream), inset = css(paint.ash(0.42)), copper = css(paint.gold);
  for (let row = 0; row < 5; row++) {
    const top = row * 52;
    for (let col = -1; col <= 8; col++) {
      const left = col * 64 + (row % 2) * 32;
      brush.beginPath();
      brush.moveTo(left + 2, top + 2);
      brush.lineTo(left + 48, top + 2);
      brush.lineTo(left + 56, top + 10);
      brush.lineTo(left + 63, top + 10);
      brush.lineTo(left + 63, top + 50);
      brush.lineTo(left + 15, top + 50);
      brush.lineTo(left + 8, top + 43);
      brush.lineTo(left + 2, top + 43);
      brush.closePath();
      brush.fillStyle = plates[(col + row + 4) % 4];
      brush.fill();
      brush.strokeStyle = highlight;
      brush.lineWidth = 0.9;
      brush.stroke();
      for (const [x, y] of [[8, 8], [56, 44]]) {
        brush.fillStyle = inset;
        brush.beginPath();
        brush.arc(left + x, top + y, 2.7, 0, TAU);
        brush.fill();
        brush.fillStyle = highlight;
        brush.beginPath();
        brush.arc(left + x - 0.4, top + y - 0.7, 1.5, 0, TAU);
        brush.fill();
      }
      brush.fillStyle = copper;
      brush.fillRect(left + 22, top + 40, 13, 2.3);
    }
  }
}

// Eight rings form a hollow wheel with bevels on both faces. Straight lands and
// sloped flanks give each tooth a readable silhouette even with few segments.
function gear(THREE, teeth, bore, root, tip, depth) {
  const vertices = [], indices = [];
  const bevel = depth * 0.27;
  const segments = teeth * 4;
  for (let i = 0; i < segments; i++) {
    const angle = TAU * i / segments;
    const r = i % 4 === 1 || i % 4 === 2 ? tip : root;
    const profile = [[bore, depth - bevel], [bore + bevel, depth], [r - bevel, depth],
      [r, depth - bevel], [r, -depth + bevel], [r - bevel, -depth],
      [bore + bevel, -depth], [bore, -depth + bevel]];
    for (const [radius, z] of profile) vertices.push(radius * Math.cos(angle), radius * Math.sin(angle), z);
    for (let j = 0; j < 8; j++) {
      const a = i * 8 + j, b = i * 8 + (j + 1) % 8;
      const c = ((i + 1) % segments) * 8 + j, d = ((i + 1) % segments) * 8 + (j + 1) % 8;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

const setup = defineModel((THREE, ctx, { group, mesh, metal, sphere, atlas, paint, high }) => {
  const map = atlas((brush, w, h) => machinePanels(brush, w, h, paint));
  mesh(sphere(0.66), metal({ map, bumpMap: map, bumpScale: 0.017, metalness: 0.48, roughness: 0.41 }));
  const bronze = metal({ color: paint.warm(14, 0.58, 0.45), emissive: paint.gold,
    emissiveIntensity: 0.09, metalness: 0.58, roughness: 0.32 });
  const bearing = new THREE.Group();
  bearing.rotation.set(-1.22, 0, -0.4, "ZXY");
  group.add(bearing);
  const collar = mesh(gear(THREE, high ? 18 : 14, 0.64, 0.75, 0.855, 0.044), bronze, bearing);
  const pinion = mesh(gear(THREE, high ? 9 : 7, 0.042, 0.099, 0.132, 0.026), bronze);
  pinion.position.set(-0.67, 0.52, 0.07);
  pinion.rotation.set(0.36, -0.21, 0);
  return { radius: 0.66, tilt: 0.09, spin: -0.045,
    update(dt, t, s) {
      bronze.emissiveIntensity = 0.09 + 0.23 * s.selected + 0.06 * s.hover;
      if (s.reducedMotion) return;
      const step = dt * (0.14 + 0.19 * s.selected);
      collar.rotation.z += step;
      pinion.rotation.z -= 2 * step;
    }
  };
});

function cloudBands(brush, width, height, paint) {
  const colors = ramp([[0, paint.ember], [0.23, paint.warm(-7, 0.62, 0.42)],
    [0.42, paint.warm(7, 0.64, 0.62)], [0.58, paint.ash(0.65)],
    [0.78, paint.warm(23, 0.39, 0.81)], [1, paint.cream]]);
  const image = brush.createImageData(width, height);
  for (let x = 0; x < width; x++) {
    const lon = TAU * (x + 0.5) / width;
    const meander = Math.sin(lon * 2), curl = Math.cos(lon * 3);
    for (let y = 0; y < height; y++) {
      const v = (y + 0.5) / height;
      const lat = v + 0.018 * meander + 0.013 * Math.sin(curl * 3.5 + v * 17)
        + 0.005 * Math.sin(lon * 8 + v * 38);
      const jet = 0.50 + 0.23 * Math.cos(TAU * (3 * lat + 0.13))
        + 0.16 * Math.sin(TAU * lat * 7) + 0.11 * Math.cos(TAU * lat * 13 + curl)
        + 0.045 * Math.sin(TAU * lat * 39 + 2.2 * meander);
      putPixel(image, 4 * (y * width + x), colors, jet);
    }
  }
  brush.putImageData(image, 0, 0);
}

// Project a small piece of inlay onto the sphere. The tangent plane faces the
// camera at longitude zero and can tilt up to carry a mark over the north pole.
function inlay(THREE, outline, triangles, radius, latitude) {
  const positions = [], normals = [];
  for (const [x, y] of outline) {
    const z = Math.sqrt(radius * radius - x * x - y * y);
    const py = y * Math.cos(latitude) + z * Math.sin(latitude);
    const pz = z * Math.cos(latitude) - y * Math.sin(latitude);
    positions.push(x, py, pz);
    normals.push(x / radius, py / radius, pz / radius);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(triangles);
  return geometry;
}

function foldedSheet(THREE, paint) {
  // An ivory pentagon and its raised, copper-backed fold share one draw call.
  const vertices = [
    -0.5, -0.68, 0, 0.5, -0.68, 0, 0.5, 0.18, 0, 0.06, 0.68, 0, -0.5, 0.68, 0,
    0.06, 0.68, 0, 0.5, 0.18, 0, 0.12, 0.23, 0.24
  ];
  const colors = [];
  for (let i = 0; i < 8; i++) (i < 5 ? paint.cream : paint.gold).toArray(colors, i * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 5, 7, 6]);
  geometry.computeVertexNormals();
  return geometry;
}

const incoming = defineModel((THREE, ctx, { group, own, mesh, metal, sphere, atlas, paint, high }) => {
  const map = atlas((brush, w, h) => cloudBands(brush, w, h, paint));
  mesh(sphere(0.69), metal({ map, bumpMap: map, bumpScale: 0.006, roughness: 0.71 }));
  const aurora = metal({ color: paint.cream, emissive: paint.gold, emissiveIntensity: 0.38,
    transparent: true, opacity: 0.53, depthWrite: false, metalness: 0.08, roughness: 0.46 });
  // Separate shaft and broad arrowhead meet at their shared edge. Short spans
  // keep every chord just above the cloud deck.
  mesh(inlay(THREE, [[-0.032, 0.14], [-0.032, 0], [0.032, 0], [0.032, 0.14],
    [-0.12, 0], [0, -0.145], [0.12, 0]],
  [0, 1, 2, 0, 2, 3, 4, 5, 1, 1, 5, 2, 2, 5, 6], 0.707, 0.88), aurora);
  const count = high ? 15 : 8;
  const sheets = own(new THREE.InstancedMesh(own(foldedSheet(THREE, paint)),
    metal({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.56, metalness: 0.12,
      emissive: paint.cream, emissiveIntensity: 0.12 }), count));
  group.add(sheets);
  sheets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sheets.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  const pose = new THREE.Object3D();
  const random = ctx.rng(3191);
  const stream = Array.from({ length: count }, (_, i) => ({
    offset: (i + random() * 0.4) / count, lane: (random() - 0.5) * 0.052,
    size: 0.04 + random() * 0.049, twist: random() * TAU
  }));
  let phase = 0;
  function placeSheets() {
    for (let i = 0; i < count; i++) {
      const sheet = stream[i], u = (sheet.offset + phase) % 1, v = 1 - u;
      const a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u;
      // The final control point is below the cloud tops. Taper both ends so a
      // sheet passes into the atmosphere before it returns to the outer trail.
      pose.position.set(-0.80 * a - 0.60 * b + 0.12 * c + 0.10 * d,
        0.43 * a + 0.77 * b + 0.91 * c + 0.46 * d + sheet.lane * Math.sin(Math.PI * u),
        0.15 * a + 0.12 * b + 0.23 * c + 0.45 * d);
      const size = sheet.size * Math.min(1, u * 10, v * 10);
      pose.scale.setScalar(size);
      pose.rotation.set(0.22 * Math.sin(sheet.twist + u * TAU), 0.48 * Math.cos(sheet.twist + u * 4),
        -0.95 + 1.8 * u + 0.32 * Math.sin(sheet.twist));
      pose.updateMatrix();
      sheets.setMatrixAt(i, pose.matrix);
    }
    sheets.instanceMatrix.needsUpdate = true;
  }
  placeSheets();
  return { radius: 0.69, tilt: -0.22, spin: 0.024,
    atmosphere: { color: css(paint.cream), strength: 0.14 },
    update(dt, t, s) {
      aurora.emissiveIntensity = 0.38 + 0.8 * s.selected + 0.12 * s.hover;
      if (s.reducedMotion || dt === 0) return;
      phase = (phase + dt * (0.095 + 0.09 * s.selected)) % 1;
      placeSheets();
    }
  };
});

function cutCrystal(THREE, scaffold, paint, random) {
  const positions = [], normals = [], colors = [];
  const source = scaffold.getAttribute("position");
  const corners = Array.from({ length: 3 }, () => new THREE.Vector3());
  const inset = corners.map(() => new THREE.Vector3());
  const centroid = new THREE.Vector3(), normal = new THREE.Vector3(), edge = new THREE.Vector3();
  const smooth = new THREE.Vector3();
  function facet(a, b, c, color, curvature) {
    normal.subVectors(b, a).cross(edge.subVectors(c, a)).normalize();
    for (const point of [a, b, c]) {
      positions.push(point.x, point.y, point.z);
      smooth.copy(point).normalize().lerp(normal, 1 - curvature).normalize();
      normals.push(smooth.x, smooth.y, smooth.z);
      colors.push(color.r, color.g, color.b);
    }
  }
  const garnet = paint.warm(-30, 0.76, 0.30), rose = paint.warm(-28, 0.54, 0.59);
  for (let i = 0; i < source.count; i += 3) {
    centroid.set(0, 0, 0);
    for (let k = 0; k < 3; k++) centroid.add(corners[k].fromBufferAttribute(source, i + k));
    centroid.multiplyScalar(1 / 3);
    const color = garnet.clone().lerp(rose, 0.14 + 0.69 * random());
    const bevel = color.clone().lerp(paint.cream, 0.21);
    for (let k = 0; k < 3; k++) inset[k].copy(corners[k]).lerp(centroid, 0.14).multiplyScalar(1.014);
    facet(inset[0], inset[1], inset[2], color, 0.48);
    for (let k = 0; k < 3; k++) {
      const next = (k + 1) % 3;
      facet(corners[k], corners[next], inset[next], bevel, 0.22);
      facet(corners[k], inset[next], inset[k], bevel, 0.22);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

const account = defineModel((THREE, ctx, { group, own, mesh, metal, high, paint }) => {
  const scaffold = new THREE.IcosahedronGeometry(0.70, high ? 2 : 1);
  let cut;
  try { cut = own(cutCrystal(THREE, scaffold, paint, ctx.rng(8219))); }
  finally { scaffold.dispose(); }
  const jewel = mesh(cut, own(new THREE.MeshPhysicalMaterial({ vertexColors: true, metalness: 0.24,
    roughness: 0.30, clearcoat: 0.72, clearcoatRoughness: 0.19 })));
  const enamel = metal({ color: paint.cream, emissive: paint.gold, emissiveIntensity: 0.55,
    roughness: 0.31, metalness: 0.38 });
  // Open shield with a keyhole in the centre. Both silhouettes are cast from
  // one inlay and have genuine negative space between them.
  const outline = [[0, 0.215], [-0.18, 0.15], [-0.16, -0.045], [-0.10, -0.15],
    [0, -0.225], [0.10, -0.15], [0.16, -0.045], [0.18, 0.15]];
  const inner = outline.map(([x, y]) => [x * 0.75, y * 0.76]);
  const vertices = outline.concat(inner), triangles = [];
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    triangles.push(i, j, j + 8, i, j + 8, i + 8);
  }
  // The round bow and flared stem meet along a chord.
  vertices.push([0, 0.04]);
  for (let i = 0; i <= 12; i++) {
    const theta = -Math.PI / 3 + i * (5 * Math.PI / 3) / 12;
    vertices.push([0.050 * Math.cos(theta), 0.04 + 0.050 * Math.sin(theta)]);
    if (i > 0) triangles.push(16, 16 + i, 17 + i);
  }
  vertices.push([-0.042, -0.089], [0.042, -0.089]);
  triangles.push(16, 29, 17, 29, 30, 31, 29, 31, 17);
  mesh(inlay(THREE, vertices, triangles, 0.721, 0.23), enamel);

  const orbit = new THREE.Group(), satellite = new THREE.Group();
  group.add(orbit);
  orbit.rotation.set(0.46, 0, 0.34, "ZXY");
  orbit.add(satellite);
  satellite.rotation.z = -0.64;
  mesh(new THREE.OctahedronGeometry(0.074), enamel, satellite);
  const panels = own(new THREE.InstancedMesh(own(new THREE.BoxGeometry(0.073, 0.066, 0.018)),
    metal({ color: paint.ash(0.53), metalness: 0.5, roughness: 0.34 }), 2));
  const matrix = new THREE.Matrix4();
  panels.setMatrixAt(0, matrix.makeTranslation(-0.09, 0, 0));
  panels.setMatrixAt(1, matrix.makeTranslation(0.09, 0, 0));
  satellite.add(panels);
  let angle = -0.27;
  function positionSatellite() {
    satellite.position.set(0.86 * Math.cos(angle), 0, 0.86 * Math.sin(angle));
  }
  positionSatellite();
  // The independent crystal turns behind a front-facing security seal.
  return { radius: 0.71, tilt: -0.11, spin: 0,
    update(dt, t, s) {
      enamel.emissiveIntensity = 0.55 + 0.85 * s.selected + 0.18 * s.hover;
      if (s.reducedMotion) return;
      jewel.rotation.y += dt * 0.061;
      angle += dt * (0.24 + 0.26 * s.selected);
      positionSatellite();
    }
  };
});

export const models = { payments, setup, import: incoming, account };
