/* Frame client for story.js: read everything, then write. Never owns an rAF. */
(() => {
  'use strict';
  if (new URLSearchParams(location.search).get('fx') === 'off') return;

  const MOTION = Object.freeze({ damping: 160, parallax: 0.065, travel: 36,
    sectionScale: 0.985, sectionOpacity: 0.86, cursorOpacity: 0.085, grainOpacity: 0.028 });
  const cleanup = [];
  const clamp = (n, low = 0, high = 1) => Math.max(low, Math.min(high, n));
  const mix = (a, b, t) => a + (b - a) * t;
  let stage, glow, grain, decorations = [], sections = [], refresh = true;
  let dead = false, mounted = false, followX = 0, followY = 0, glowOpacity = 0;
  let pageVisible = false, reduced = false, mobile = false;
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)');

  function listen(target, event, handler, options) {
    target.addEventListener(event, handler, options);
    cleanup.push(() => target.removeEventListener(event, handler, options));
  }

  function wake() {
    if (!dead) document.dispatchEvent(new CustomEvent('orbix:fx-wake'));
  }

  function save(element, properties) {
    return properties.map(name => [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
  }

  function restore(element, values) {
    values.forEach(([name, value, priority]) => {
      if (value) element.style.setProperty(name, value, priority);
      else element.style.removeProperty(name);
    });
  }

  function discover() {
    const known = new Set(decorations.map(item => item.element));
    document.querySelectorAll('[data-parallax]').forEach(element => {
      if (known.has(element)) return;
      const requested = Number(element.getAttribute('data-parallax'));
      decorations.push({ element, owned: false,
        factor: clamp(Number.isFinite(requested) && requested !== 0 ? requested : MOTION.parallax, -0.2, 0.2),
        value: 0, target: 0, visible: false, saved: save(element, ['translate']) });
    });
    const existing = new Set(sections.map(item => item.element));
    document.querySelectorAll('main > section:not(#hero)').forEach(element => {
      if (existing.has(element)) return;
      sections.push({ element, done: false, progress: 0,
        saved: save(element, ['scale', 'opacity']) });
    });
    refresh = false;
  }

  const client = {
    active: false,
    read(context) {
      if (dead || !mounted) return;
      if (refresh) discover();
      reduced = context.reduced;
      mobile = context.mobile;
      const page = document.querySelector('main');
      const pageRect = page && page.getBoundingClientRect();
      pageVisible = !!pageRect && pageRect.bottom > 0 && pageRect.top < context.height;
      const damping = 1 - Math.exp(-context.dt / MOTION.damping);
      let settling = false;
      decorations.forEach(item => {
        const rect = item.owned ? null : item.element.getBoundingClientRect();
        item.visible = pageVisible && (item.owned || (rect.bottom > -80 && rect.top < context.height + 80));
        const middle = item.owned ? context.height * item.home : rect.top + rect.height / 2 - item.value;
        const drift = item.owned ? Math.sin(context.scrollY / 1100 + item.home * 5) * MOTION.travel
          : clamp((middle - context.height / 2) * item.factor, -MOTION.travel, MOTION.travel);
        item.target = reduced ? 0 : drift * (mobile ? 0.35 : 1);
        if (item.visible) {
          item.value = mix(item.value, item.target, damping);
          if (Math.abs(item.value - item.target) < 0.03) item.value = item.target;
          settling ||= Math.abs(item.value - item.target) > 0.03;
        }
      });
      sections.forEach(item => {
        // Read live bounds; leave the section's existing child reveals intact.
        const rect = item.element.getBoundingClientRect();
        item.visible = rect.bottom > 0 && rect.top < context.height;
        if (reduced) { item.progress = 1; return; }
        const entering = clamp((context.height - rect.top) / Math.max(1, context.height * 0.38));
        item.progress = Math.max(item.progress, entering);
        item.done ||= item.progress >= 1;
      });
      const pointer = context.pointer;
      const showGlow = !reduced && !mobile && fine.matches && pointer.active && pageVisible;
      if (showGlow) {
        followX = mix(followX || pointer.x, pointer.x, damping);
        followY = mix(followY || pointer.y, pointer.y, damping);
      }
      glowOpacity = mix(glowOpacity, showGlow ? MOTION.cursorOpacity : 0, damping);
      if (glowOpacity < 0.001) glowOpacity = 0;
      settling ||= showGlow && (Math.abs(followX - pointer.x) + Math.abs(followY - pointer.y) > 0.1);
      settling ||= Math.abs(glowOpacity - (showGlow ? MOTION.cursorOpacity : 0)) > 0.001;
      client.active = !reduced && pageVisible && settling;
    },
    write() {
      if (dead || !mounted) return;
      stage.style.opacity = pageVisible && !reduced ? '1' : '0';
      grain.style.opacity = pageVisible && !reduced && !mobile ? String(MOTION.grainOpacity) : '0';
      glow.style.opacity = String(glowOpacity);
      glow.style.transform = `translate3d(${followX.toFixed(2)}px,${followY.toFixed(2)}px,0) translate(-50%,-50%)`;
      decorations.forEach(item => {
        if (reduced) {
          if (item.applied) restore(item.element, item.saved);
          item.applied = false;
          return;
        }
        if (!item.visible) return;
        // Individual translate composes with the host's existing transform.
        item.element.style.translate = `0 ${item.value.toFixed(2)}px`;
        item.applied = true;
      });
      sections.forEach(item => {
        if (reduced || item.done) {
          if (item.applied) restore(item.element, item.saved);
          item.applied = false;
          return;
        }
        if (!item.visible) return;
        const p = 1 - Math.pow(1 - item.progress, 3);
        item.element.style.scale = String(mix(MOTION.sectionScale, 1, p));
        item.element.style.opacity = String(mix(MOTION.sectionOpacity, 1, p));
        item.applied = true;
      });
    }
  };

  function mount() {
    if (dead || mounted || !document.body || !document.querySelector('main')) return;
    mounted = true;
    stage = document.createElement('div');
    stage.className = 'orbix-motion-stage';
    stage.setAttribute('aria-hidden', 'true');
    // Three quiet orbital fragments if the page supplies no decorative parallax.
    if (!document.querySelector('[data-parallax]')) {
      stage.innerHTML = '<svg class="orbix-motion-scenery" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid slice" focusable="false">'
        + '<g class="orbix-motion-orbit"><ellipse cx="130" cy="260" rx="240" ry="150" transform="rotate(-28 130 260)"/><circle cx="320" cy="167" r="4"/></g>'
        + '<g class="orbix-motion-orbit"><ellipse cx="940" cy="640" rx="210" ry="260" transform="rotate(32 940 640)"/><circle cx="759" cy="545" r="3"/></g>'
        + '<g class="orbix-motion-orbit"><circle cx="500" cy="1040" r="150"/></g></svg>';
      stage.querySelectorAll('g').forEach((element, index) => {
        decorations.push({ element, owned: true, home: 0.2 + index * 0.3,
          value: 0, target: 0, visible: false, saved: save(element, ['translate']) });
      });
    }
    glow = document.createElement('div');
    glow.className = 'orbix-motion-glow';
    stage.appendChild(glow);
    grain = document.createElement('div');
    grain.className = 'orbix-motion-grain';
    grain.setAttribute('aria-hidden', 'true');
    document.body.append(stage, grain);
    document.documentElement.setAttribute('data-orbix-motion', '');
    discover();
    register();
  }

  function register() {
    if (!dead && mounted) document.dispatchEvent(new CustomEvent('orbix:frame-client', { detail: client }));
  }

  function destroy() {
    if (dead) return;
    dead = true;
    client.active = false;
    cleanup.splice(0).forEach(fn => fn());
    sections.forEach(item => { if (item.applied) restore(item.element, item.saved); });
    decorations.forEach(item => { if (item.applied) restore(item.element, item.saved); });
    if (stage) stage.remove();
    if (grain) grain.remove();
    document.documentElement.removeAttribute('data-orbix-motion');
    document.dispatchEvent(new CustomEvent('orbix:frame-remove', { detail: client }));
  }

  listen(document, 'orbix:story-ready', register);
  listen(document, 'orbix:story-destroy', destroy);
  listen(document, 'orbix:sections-ready', () => { refresh = true; wake(); });
  listen(window, 'resize', () => { refresh = true; wake(); }, { passive: true });
  listen(window, 'load', () => { refresh = true; wake(); }, { once: true });
  listen(window, 'popstate', () => {
    if (new URLSearchParams(location.search).get('fx') === 'off') destroy();
  });
  if (document.readyState === 'loading') listen(document, 'DOMContentLoaded', mount, { once: true });
  else mount();
})();
