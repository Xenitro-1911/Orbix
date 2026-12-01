/* One scroll-driven character. All geometry is local; all colour comes from CSS. */
(() => {
  'use strict';

  if (window.OrbixStory) window.OrbixStory.destroy();
  if (new URLSearchParams(location.search).get('fx') === 'off') {
    window.OrbixStory = { destroy() {} };
    return;
  }

  const FX = Object.freeze({ damping: 110, attractionRadius: 180, attraction: 7,
    stretch: 0.18, particles: 24, mobileParticles: 6, trailLife: 600, landingTime: 900,
    anchorLine: 0.52 });

  const N = 64;
  const SIZE = 112;
  const names = ['hero', 'problem', 'how-1', 'how-2', 'how-3', 'how-4', 'features', 'pilot', 'cta'];
  const desktopStates = ['bead', 'invoice', 'invoice', 'due', 'alert', 'check', 'orbit', 'calm', 'bead'];
  const mobileStates = ['bead', 'invoice', 'invoice', 'due', 'due', 'check', 'due', 'calm', 'bead'];
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const compact = window.matchMedia('(max-width: 719px)');
  const cleanups = [];
  let orb, nodes = [], blockers = [], textRects = [];
  let paths, halo, detail, clock, stamp, glint, satellites, visual;
  let raf = 0, lastTime = 0, elapsed = 0, scrollPosition = null;
  let destroyed = false, transitioning = document.documentElement.hasAttribute('data-vt');
  let dirty = true, requery = true;
  let observer = null;
  let width = 0, height = 0, maxScroll = 0;
  let morphKey = '', opacityPosition = 0;
  const clients = new Set();
  const pointer = { x: 0, y: 0, active: false };
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
  const captions = ['Every invoice, in orbit', 'An invoice arrives', 'Captured in one place',
    'Due date set automatically', 'Before it is overdue', 'Marked paid',
    'One orbit for every location', 'Grounded in real workflows', 'Your next move'];
  const captionChapters = names;
  let aura, trail, dots = [], particles = [], caption, labels = [], captionBoxes = [];
  let ripple, previous = null, speed = 0, leanX = 0, leanY = 0;
  let landing = -Infinity, landed = false, main;

  const clamp = (n, low = 0, high = 1) => Math.max(low, Math.min(high, n));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);

  function circle(radius) {
    return Array.from({ length: N }, (_, i) => {
      const angle = -Math.PI / 2 + i * Math.PI * 2 / N;
      return [56 + Math.cos(angle) * radius, 56 + Math.sin(angle) * radius];
    });
  }

  function polygon(vertices) {
    const lengths = vertices.map((p, i) => {
      const q = vertices[(i + 1) % vertices.length];
      return Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    const perimeter = lengths.reduce((sum, length) => sum + length, 0);
    return Array.from({ length: N }, (_, i) => {
      let distance = perimeter * i / N;
      let edge = 0;
      while (edge < lengths.length - 1 && distance > lengths[edge]) {
        distance -= lengths[edge++];
      }
      const a = vertices[edge], b = vertices[(edge + 1) % vertices.length];
      const t = lengths[edge] ? distance / lengths[edge] : 0;
      return [mix(a[0], b[0], t), mix(a[1], b[1], t)];
    });
  }

  // Every silhouette and hole has exactly 64 points, including the closed holes.
  const shapes = {
    bead: { outer: circle(14), inner: circle(0) },
    invoice: {
      outer: polygon([[33, 18], [67, 18], [80, 31], [80, 93], [32, 93], [32, 18]]),
      inner: circle(0)
    },
    due: { outer: circle(30), inner: circle(25) },
    alert: {
      outer: polygon([[56, 22], [63, 26], [66, 32], [73, 37], [76, 49],
        [76, 65], [84, 76], [84, 79], [28, 79], [28, 76], [36, 65],
        [36, 49], [39, 37], [46, 32], [49, 26]]),
      inner: circle(0)
    },
    check: {
      outer: polygon([[27, 55], [37, 45], [49, 58], [76, 30],
        [87, 41], [49, 81]]),
      inner: circle(0)
    },
    orbit: { outer: circle(31), inner: circle(28) },
    calm: { outer: circle(17), inner: circle(0) }
  };

  function morph(a, b, t) {
    return ['outer', 'inner'].map(part => {
      const points = a[part].map((p, i) => {
        const q = b[part][i];
        return `${mix(p[0], q[0], t).toFixed(2)},${mix(p[1], q[1], t).toFixed(2)}`;
      });
      return `M${points.join('L')}Z`;
    }).join('');
  }

  function listen(target, event, handler, options) {
    target.addEventListener(event, handler, options);
    cleanups.push(() => target.removeEventListener(event, handler, options));
  }

  function watchMedia(media) {
    if (media.addEventListener) listen(media, 'change', refresh);
    else {
      media.addListener(refresh);
      cleanups.push(() => media.removeListener(refresh));
    }
  }

  function queryAnchors() {
    nodes = names.flatMap((name, index) => {
      const element = document.querySelector(`[data-story-anchor="${name}"]`);
      if (!element) return [];
      // An empty marker inside a button lands at the button's actual centre.
      const target = name === 'cta' ? element.closest('button, a, [role="button"]') || element : element;
      return [{ name, index, element, target }];
    });
    blockers = Array.from(document.querySelectorAll(
      'main h1, main h2, main h3, main p, main li, main label, main button, main a, main dt, main dd, main td, main th, main figcaption'
    )).filter(element => !element.matches('li') || !element.querySelector('h1, h2, h3, p, li'));
    requery = false;
  }

  function refresh() {
    dirty = true;
    requery = true;
    requestTick();
  }

  function measure(scrollY) {
    if (requery) queryAnchors();
    width = document.documentElement.clientWidth;
    height = window.innerHeight;
    // Read all layout before the render phase. Live anchor rects also track sticky layouts.
    const measured = nodes.filter(node => node.element.isConnected).map(node => {
      const rect = node.target.getBoundingClientRect();
      const present = node.target.getClientRects().length > 0;
      return { ...node, present, width: rect.width, height: rect.height, x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2 + scrollY };
    }).filter(node => node.present);
    if (dirty) {
      maxScroll = Math.max(0, document.documentElement.scrollHeight - height);
      captionBoxes = labels.map(label => ({ width: label.offsetWidth, height: label.offsetHeight }));
      dirty = false;
    }
    // Choreography and sticky content can move text without resizing the page.
    textRects = blockers.filter(element => element.isConnected).map(element => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top + scrollY,
          bottom: rect.bottom + scrollY };
      });
    return measured.sort((a, b) => a.y - b.y || a.index - b.index);
  }

  function sample(measured, scrollY) {
    const states = compact.matches ? mobileStates : desktopStates;
    const knots = [];
    measured.forEach(node => {
      const stop = clamp(node.y - height * FX.anchorLine, 0, maxScroll);
      const point = { ...node, stop, state: states[node.index] };
      // At the document ends several anchors may share a reachable scroll stop.
      if (knots.length && stop === knots[knots.length - 1].stop) knots[knots.length - 1] = point;
      else knots.push(point);
    });
    if (!knots.length) return null;
    let index = 0;
    while (index < knots.length - 1 && scrollPosition >= knots[index + 1].stop) index++;
    const a = knots[index], b = knots[Math.min(index + 1, knots.length - 1)];
    const t = a === b ? 0 : clamp((scrollPosition - a.stop) / Math.max(1, b.stop - a.stop));
    const before = knots[Math.max(0, index - 1)];
    const after = knots[Math.min(knots.length - 1, index + 2)];
    const eased = smooth(t);
    // Hermite x tangents keep the journey curved without overshooting vertically.
    const m0 = (b.x - before.x) * 0.5;
    const m1 = (after.x - a.x) * 0.5;
    let x = (2 * t ** 3 - 3 * t ** 2 + 1) * a.x + (t ** 3 - 2 * t ** 2 + t) * m0
      + (-2 * t ** 3 + 3 * t ** 2) * b.x + (t ** 3 - t ** 2) * m1;
    const y = mix(a.y, b.y, t);
    const weights = Object.fromEntries(names.map(name => [name, 0]));
    weights[a.name] += 1 - eased;
    weights[b.name] += eased;
    if (compact.matches) {
      // The mobile journey lives in the margin, then docks precisely at the CTA.
      x = mix(width - 22, x, weights.cta);
    }
    const radius = compact.matches ? 22 : 42;
    const docked = weights.cta > 0.999;
    if (!docked) x = clamp(x, radius, Math.max(radius, width - radius));
    const overlapping = textRects.some(rect => x + radius > rect.left && x - radius < rect.right
      && y + radius > rect.top && y - radius < rect.bottom);
    return { a: a.state, b: b.state, t: eased, x, y: y - scrollY, weights,
      opacity: overlapping ? (compact.matches ? 0.12 : 0.24) : (compact.matches ? 0.65 : 0.95) };
  }

  function render(frame) {
    const w = frame.weights;
    const mobile = compact.matches;
    const invoiceWeight = (frame.a === 'invoice' ? 1 - frame.t : 0)
      + (frame.b === 'invoice' ? frame.t : 0);
    const dueWeight = (frame.a === 'due' ? 1 - frame.t : 0)
      + (frame.b === 'due' ? frame.t : 0);
    const key = frame.a === frame.b ? frame.a : `${frame.a}:${frame.b}:${frame.t.toFixed(4)}`;
    const idle = w.hero + (landed ? w.cta * clamp((elapsed - landing - FX.landingTime) / 400) : 0);
    const pulse = reduced.matches ? 0 : (1 + Math.sin(elapsed * Math.PI * 2 / 3200)) / 2 * idle;
    const beadWeight = w.hero + w.cta;
    const wobble = reduced.matches || mobile ? 0 : Math.sin(elapsed / 220) * 3 * w.problem;
    const scale = mobile ? 0.52 : 1;
    orb.style.transform = `translate3d(${frame.x.toFixed(2)}px,${frame.y.toFixed(2)}px,0) translate(-50%,-50%) scale(${scale}) rotate(${wobble.toFixed(2)}deg)`;
    orb.style.opacity = String(frame.opacity);
    const stretch = reduced.matches ? 0 : speed * FX.stretch * (mobile ? 0.35 : 1);
    visual.style.transform =
      `scale(${1 - stretch * 0.6},${1 + stretch})`;
    aura.style.opacity = String((beadWeight + w.pilot * 0.6) * (0.55 + pulse * 0.2));
    aura.style.transform = `scale(${1 + pulse * 0.08})`;
    if (key !== morphKey) {
      const d = morph(shapes[frame.a], shapes[frame.b], frame.t);
      paths.forEach(path => path.setAttribute('d', d));
      morphKey = key;
    }
    paths[1].style.opacity = String(invoiceWeight);
    paths[2].style.opacity = String(w.problem * 0.3);
    paths[3].style.opacity = String(w['how-4']);
    paths[4].style.opacity = String((beadWeight + w.pilot) * 0.8);
    detail.style.opacity = String(invoiceWeight);
    clock.style.opacity = String(dueWeight);
    stamp.style.opacity = String(w.problem * 0.42);
    halo.style.opacity = String(beadWeight * (0.12 + pulse * 0.1));
    halo.setAttribute('transform', `translate(56 56) scale(${1 + pulse * 0.12}) translate(-56 -56)`);
    glint.style.opacity = String(beadWeight * 0.7);
    satellites.style.opacity = String(mobile ? 0 : w.features);
    if (!mobile && w.features > 0) satellites.setAttribute('transform', `rotate(${(elapsed * 0.012) % 360} 56 56)`);
  }

  function prepare(frame, context, measured) {
    const dx = pointer.x - frame.x, dy = pointer.y - frame.y;
    const pointerDistance = Math.hypot(dx, dy);
    const pull = !reduced.matches && !compact.matches && fine.matches && pointer.active
      ? Math.pow(1 - clamp(pointerDistance / FX.attractionRadius), 2) * (1 - frame.weights.cta) : 0;
    const ease = 1 - Math.exp(-context.dt / 100);
    leanX = mix(leanX, dx / Math.max(1, pointerDistance) * FX.attraction * pull, ease);
    leanY = mix(leanY, dy / Math.max(1, pointerDistance) * FX.attraction * pull, ease);
    if (frame.weights.cta > 0.995 || reduced.matches) leanX = leanY = 0;
    if (!reduced.matches) { frame.x += leanX; frame.y += leanY; }
    const docY = frame.y + context.scrollY;
    const distance = previous ? Math.hypot(frame.x - previous.x, docY - previous.y) : 0;
    speed = mix(speed, clamp(distance / context.dt / 2.5), 1 - Math.exp(-context.dt / 90));
    frame.onScreen = frame.y > -90 && frame.y < height + 90;
    const limit = compact.matches ? FX.mobileParticles : FX.particles;
    particles = particles.filter(p => elapsed - p.born < FX.trailLife).slice(-limit);
    if (!reduced.matches && frame.onScreen && previous && distance > 5 && distance < height * 0.7) {
      const count = Math.min(3, Math.ceil(distance / 12));
      for (let i = 1; i <= count; i++) {
        const t = i / count;
        particles.push({ x: mix(previous.x, frame.x, t), y: mix(previous.y, docY, t),
          born: elapsed, opacity: frame.opacity });
      }
      particles = particles.slice(-limit);
    }
    if (reduced.matches || distance > height * 0.7) particles = [];
    previous = { x: frame.x, y: docY };
    frame.caption = null;
    if (!compact.matches && !reduced.matches && frame.onScreen) {
      const index = captionChapters.findIndex(name => frame.weights[name] > 0.72);
      const box = captionBoxes[index] && { width: captionBoxes[index].width,
        height: Math.max(...captionBoxes.map(item => item.height)) };
      if (box) {
        const gap = 64, cy = frame.y + context.scrollY;
        const candidates = [[frame.x + gap, cy - box.height / 2],
          [frame.x - gap - box.width, cy - box.height / 2],
          [frame.x - box.width / 2, cy - gap - box.height],
          [frame.x - box.width / 2, cy + gap]];
        const free = candidates.find(([x, y]) => x >= 18 && x + box.width <= width - 18
          && y - context.scrollY > 90 && y + box.height - context.scrollY < height - 20
          && !textRects.some(r => x + box.width + 12 > r.left && x - 12 < r.right
            && y + box.height + 12 > r.top && y - 12 < r.bottom));
        if (free) frame.caption = { index, x: free[0], y: free[1] - context.scrollY,
          opacity: clamp((frame.weights[captionChapters[index]] - 0.72) / 0.22) };
      }
    }
    const cta = measured.find(node => node.name === 'cta');
    if (frame.weights.cta < 0.5) landed = false;
    if (!reduced.matches && frame.onScreen && frame.weights.cta > 0.995
      && Math.abs(scrollPosition - context.scrollY) < 0.6 && !landed) {
      landed = true;
      landing = elapsed;
    }
    frame.landing = cta && landed && !reduced.matches
      ? { x: cta.x, y: cta.y - context.scrollY, width: cta.width, height: cta.height,
        t: clamp((elapsed - landing) / FX.landingTime) } : null;
    return frame;
  }

  function renderExtras(frame, context) {
    dots.forEach((dot, i) => {
      const p = particles[i];
      const life = p ? 1 - (elapsed - p.born) / FX.trailLife : 0;
      dot.style.opacity = String(p ? life * life * p.opacity * 0.38 : 0);
      if (p) dot.setAttribute('transform', `translate(${p.x.toFixed(2)} ${(p.y - context.scrollY).toFixed(2)}) scale(${0.3 + life})`);
    });
    const cap = frame && frame.caption;
    // Hide immediately when no collision-free position exists, including during fade-out.
    caption.style.opacity = cap ? '1' : '0';
    labels.forEach((label, i) => {
      label.style.opacity = cap && cap.index === i ? String(cap.opacity) : '0';
    });
    if (cap) caption.style.transform = `translate3d(${cap.x.toFixed(2)}px,${cap.y.toFixed(2)}px,0)`;
    const land = frame && frame.landing;
    ripple.style.opacity = land && land.t < 1 ? String((1 - land.t) * 0.55) : '0';
    if (land && land.t < 1) {
      const spread = 1 - Math.pow(1 - land.t, 3);
      ripple.style.transform = `translate3d(${land.x}px,${land.y}px,0) translate(-50%,-50%) scale(${land.width / SIZE * (1 + spread * 0.35)},${land.height / SIZE * (1 + spread * 0.8)})`;
    }
  }

  function tick(time) {
    raf = 0;
    if (destroyed || transitioning || document.hidden || !orb) return;
    const dt = lastTime ? Math.min(64, time - lastTime) : 16;
    lastTime = time;
    elapsed += dt;
    const scrollY = window.scrollY || 0;
    if (new URLSearchParams(location.search).get('fx') === 'off') { destroy(); return; }
    const context = { dt, elapsed, scrollY, width: document.documentElement.clientWidth,
      height: window.innerHeight, reduced: reduced.matches, mobile: compact.matches, pointer };
    // Each client measures first. No component is allowed to write in its read phase.
    clients.forEach(client => client.read(context));
    const measured = measure(scrollY);
    if (scrollPosition === null || reduced.matches) scrollPosition = scrollY;
    else scrollPosition = mix(scrollPosition, scrollY, 1 - Math.exp(-dt / FX.damping));
    if (Math.abs(scrollPosition - scrollY) < 0.05) scrollPosition = scrollY;
    let frame;
    if (reduced.matches) {
      const hero = measured.find(node => node.name === 'hero');
      if (hero) {
        frame = { a: 'bead', b: 'bead', t: 0,
          x: compact.matches ? width - 22 : hero.x, y: hero.y - scrollY,
          weights: Object.fromEntries(names.map(name => [name, name === 'hero' ? 1 : 0])), opacity: 0.45 };
      }
    } else frame = sample(measured, scrollY);
    if (frame) prepare(frame, context, measured);
    const mainRect = main && main.getBoundingClientRect();
    const inPage = mainRect && mainRect.bottom > 0 && mainRect.top < height;
    // No reads below this line: all clients now commit their prepared changes.
    if (frame) {
      opacityPosition = reduced.matches ? frame.opacity
        : mix(opacityPosition, frame.opacity, 1 - Math.exp(-dt / 90));
      frame.opacity = opacityPosition;
      render(frame);
    } else {
      opacityPosition = 0;
      particles = [];
      previous = null;
      speed = 0;
      orb.style.opacity = '0';
    }
    renderExtras(frame, context);
    clients.forEach(client => client.write(context));
    const liveOrb = frame && frame.onScreen && (frame.weights.hero + frame.weights.problem
      + frame.weights.features + frame.weights.cta > 0.01);
    const settling = Math.abs(scrollPosition - scrollY) > 0.05 || speed > 0.005
      || Math.abs(leanX) + Math.abs(leanY) > 0.01;
    if (!reduced.matches && inPage && (liveOrb || settling || particles.length
      || Array.from(clients).some(client => client.active))) requestTick();
  }

  function requestTick() {
    if (!raf && orb && !destroyed && !transitioning && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function pause() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastTime = 0;
    previous = null;
    particles = [];
    dots.forEach(dot => { dot.style.opacity = '0'; });
  }

  function mount() {
    if (destroyed || orb || !document.body) return;
    orb = document.createElement('div');
    orb.className = 'orbix-story';
    orb.setAttribute('aria-hidden', 'true');
    orb.innerHTML = `<span class="orbix-story__aura"></span><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" focusable="false" aria-hidden="true">
      <defs><radialGradient id="orbix-story-depth" cx="32%" cy="24%" r="78%">
        <stop class="orbix-story__light-stop" offset="0" stop-opacity="0.95"/>
        <stop class="orbix-story__accent-stop" offset="0.4" stop-opacity="0"/>
        <stop class="orbix-story__shade-stop" offset="1" stop-opacity="0.65"/>
      </radialGradient></defs>
      <circle class="orbix-story__halo" cx="56" cy="56" r="24"/>
      <g fill-rule="evenodd" stroke-linejoin="round">
        <path class="orbix-story__shape"/>
        <path class="orbix-story__paper"/>
        <path class="orbix-story__danger"/>
        <path class="orbix-story__paid"/>
        <path class="orbix-story__depth"/>
      </g>
      <g class="orbix-story__invoice" fill="none" stroke-linecap="round">
        <path d="M67 19V32H79M42 43H67M42 51H61M42 74H68M42 82H57"/>
      </g>
      <g class="orbix-story__clock" fill="none" stroke-linecap="round">
        <path d="M56 37V56L68 63M56 29V32M80 56H83M56 80V83M29 56H32"/>
      </g>
      <text class="orbix-story__stamp" x="56" y="66" text-anchor="middle" transform="rotate(-10 56 62)">OVERDUE</text>
      <g class="orbix-story__glint">
        <circle cx="56" cy="56" r="14" fill="none" stroke="var(--on-accent)" stroke-width="0.8"/>
        <circle cx="52" cy="51" r="3"/>
      </g>
      <g class="orbix-story__satellites">
        <circle cx="56" cy="13" r="4"/><circle cx="93" cy="77" r="3"/>
        <circle cx="19" cy="77" r="3"/>
      </g>
    </svg>`;
    paths = orb.querySelectorAll('g[fill-rule] path');
    halo = orb.querySelector('.orbix-story__halo');
    detail = orb.querySelector('.orbix-story__invoice');
    clock = orb.querySelector('.orbix-story__clock');
    stamp = orb.querySelector('.orbix-story__stamp');
    glint = orb.querySelector('.orbix-story__glint');
    satellites = orb.querySelector('.orbix-story__satellites');
    aura = orb.querySelector('.orbix-story__aura');
    visual = orb.querySelector('svg');
    main = document.querySelector('main');
    document.body.appendChild(orb);
    // Vector trail: no devicePixelRatio-sized canvas or raster backing buffer.
    trail = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    trail.classList.add('orbix-story-trail');
    trail.setAttribute('aria-hidden', 'true');
    trail.setAttribute('focusable', 'false');
    for (let i = 0; i < FX.particles; i++) {
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('r', String(i % 3 === 0 ? 2 : 1));
      dot.style.opacity = '0';
      trail.appendChild(dot);
      dots.push(dot);
    }
    document.body.appendChild(trail);
    caption = document.createElement('div');
    caption.className = 'orbix-story-caption';
    caption.setAttribute('aria-hidden', 'true');
    captions.forEach(text => {
      const label = document.createElement('span');
      label.textContent = text;
      caption.appendChild(label);
      labels.push(label);
    });
    document.body.appendChild(caption);
    ripple = document.createElement('div');
    ripple.className = 'orbix-story-ripple';
    ripple.setAttribute('aria-hidden', 'true');
    ripple.innerHTML = '<svg viewBox="0 0 112 112" focusable="false"><circle cx="56" cy="56" r="54" vector-effect="non-scaling-stroke"/></svg>';
    document.body.appendChild(ripple);
    if (window.ResizeObserver) {
      observer = new ResizeObserver(() => { dirty = true; requestTick(); });
      observer.observe(document.body);
    }
    refresh();
    document.dispatchEvent(new CustomEvent('orbix:story-ready'));
  }

  function destroy() {
    destroyed = true;
    pause();
    cleanups.splice(0).forEach(cleanup => cleanup());
    if (observer) observer.disconnect();
    if (orb) orb.remove();
    [trail, caption, ripple].forEach(element => { if (element) element.remove(); });
    particles = dots = labels = [];
    document.dispatchEvent(new CustomEvent('orbix:story-destroy'));
    clients.clear();
    orb = null;
    nodes = blockers = textRects = [];
    if (window.OrbixStory === api) delete window.OrbixStory;
  }

  const api = { destroy };
  window.OrbixStory = api;
  listen(window, 'scroll', requestTick, { passive: true });
  listen(window, 'resize', refresh, { passive: true });
  listen(window, 'load', refresh, { once: true });
  listen(window, 'pageshow', refresh);
  listen(window, 'popstate', refresh);
  listen(document, 'orbix:frame-client', event => {
    if (event.detail && typeof event.detail.read === 'function' && typeof event.detail.write === 'function') {
      clients.add(event.detail);
      requestTick();
    }
  });
  listen(document, 'orbix:frame-remove', event => { clients.delete(event.detail); });
  listen(document, 'orbix:fx-wake', requestTick);
  listen(window, 'pointermove', event => {
    if (event.pointerType === 'touch') return;
    pointer.x = event.clientX; pointer.y = event.clientY; pointer.active = true;
    requestTick();
  }, { passive: true });
  listen(document, 'pointerleave', () => { pointer.active = false; requestTick(); });
  listen(document, 'orbix:vt-start', () => { transitioning = true; pause(); });
  listen(document, 'orbix:vt-end', () => { transitioning = false; refresh(); });
  listen(document, 'orbix:sections-ready', refresh);
  listen(document, 'visibilitychange', () => { if (document.hidden) pause(); else refresh(); });
  watchMedia(reduced);
  watchMedia(compact);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!destroyed) refresh(); });
  if (document.readyState === 'loading') listen(document, 'DOMContentLoaded', mount, { once: true });
  else mount();
})();
