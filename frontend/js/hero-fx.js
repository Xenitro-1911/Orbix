/* ==========================================================================
   Orbix hero effects
   - Orbital contour field: WebGL fragment shader on one fullscreen triangle
   - Kinetic headline: word mask-reveal, cursor-weighted letters
   - Magnetic primary buttons, tilted glass with a moving specular highlight
   - Nav: hides on scroll down, returns on scroll up, glass intensifies,
     accent scroll-progress line

   Off switch: the <head> script sets html[data-fx="off"] for ?fx=off or
   prefers-reduced-motion; then this file does nothing at all.
   Exposes only window.Orbix.fx (merged, never replacing window.Orbix).
   ========================================================================== */
(function () {
  "use strict";

  var root = document.documentElement;
  var hero = document.getElementById("hero");
  if (root.getAttribute("data-fx") !== "on" || !hero) {
    root.classList.remove("fx-pending");
    return;
  }

  /* ---------- Knobs ---------- */
  var FX = {
    maxDpr: 1.5,          // render resolution cap for the shader
    fps: 30,              // shader frame cap
    fieldEase: 420,       // ms: how lazily the field follows the cursor
    letterRadius: 200,    // px: cursor reach over headline letters
    letterWeight: 140,    // extra wght at the cursor (base is the CSS weight)
    letterTrack: 0.014,   // extra letter-spacing (em) at the cursor
    magnetReach: 56,      // px around a button where it starts to pull
    magnetPull: 0.32,     // share of the cursor offset the button follows
    magnetMax: 12,        // px cap on button travel
    tiltMax: 6,           // deg cap on glass tilt
    navHideAfter: 1.5,    // nav stays put until scrolled this many nav heights
    navDelta: 6           // px of scroll before hide/show reacts
  };

  var fine = window.matchMedia("(hover: hover) and (pointer: fine)");
  var vt = false;                          // a theme transition is running
  var heroVisible = true;
  var pointer = { x: 0, y: 0, active: false };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function approach(cur, target, dt, ms) { return cur + (target - cur) * (1 - Math.exp(-dt / ms)); }

  /* ---------- Shared frame loop: only runs while something is still moving ---------- */
  var tasks = [];
  var raf = 0, lastT = 0;
  function loop(now) {
    raf = 0;
    if (vt || document.hidden) { lastT = 0; return; }
    var dt = lastT ? Math.min(64, now - lastT) : 16;
    lastT = now;
    var busy = false;
    for (var i = 0; i < tasks.length; i++) if (tasks[i](dt)) busy = true;
    if (busy) raf = requestAnimationFrame(loop);
    else lastT = 0;
  }
  function kick() {
    if (!raf && !vt && !document.hidden) raf = requestAnimationFrame(loop);
  }

  /* ======================================================================
     1. Orbital contour field (WebGL)
     ====================================================================== */
  var field = (function () {
    var VERT = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
    var FRAG = [
      "#ifdef GL_FRAGMENT_PRECISION_HIGH",
      "precision highp float;",
      "#else",
      "precision mediump float;",
      "#endif",
      "uniform vec2 uRes;uniform float uTime;uniform vec2 uMouse;",
      "uniform vec3 uBg;uniform vec3 uInk;uniform vec3 uAccent;",
      "uniform float uLines;uniform float uGlow;",
      "float hash(vec2 p){p=fract(p*vec2(234.34,435.345));p+=dot(p,p+34.23);return fract(p.x*p.y);}",
      "float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);",
      " return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),u.x),u.y);}",
      "float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}",
      "void main(){",
      " vec2 uv=gl_FragCoord.xy/uRes;float asp=uRes.x/uRes.y;",
      " vec2 p=vec2(uv.x*asp,uv.y);vec2 m=vec2(uMouse.x*asp,uMouse.y);",
      " vec2 c=vec2(asp*.76,.5);c+=(m-c)*.06;",                       // orbit centre near the panel, drifts to the cursor
      " float t=uTime;",
      " vec2 q=vec2(fbm(p*1.6+vec2(0.,t*.03)),fbm(p*1.6+vec2(5.2,-t*.025)));",
      " vec2 w=p+(q-.5)*.45;",                                       // ink-like domain warp
      " float d=length(w-c);float md=length(p-m);",
      " float f=(d-.06*exp(-md*md*9.))*14.-t*.18;",                  // rings bend around the cursor and drift outward
      " float band=abs(fract(f)-.5);float px=14./uRes.y;",
      " float line=1.-smoothstep(px*.6,px*1.8,band);",               // ~1.2 device-pixel contour lines
      " float fade=(1.-smoothstep(.15,1.35,d))*smoothstep(0.,.28,uv.y);", // edge0<edge1 (portable)
      " float glow=exp(-d*d*3.2)*(.55+.45*fbm(w*2.2+t*.05))+.5*exp(-md*md*14.);",
      " vec3 col=mix(uBg,uInk,line*uLines*fade);",
      " col=mix(col,uAccent,clamp(glow*uGlow*smoothstep(0.,.35,uv.y),0.,1.));",
      " col+=(hash(gl_FragCoord.xy+fract(t))-.5)/255.;",             // dither: no banding
      " gl_FragColor=vec4(col,1.);",
      "}"
    ].join("\n");

    var canvas = document.createElement("canvas");
    canvas.className = "hero-fx-canvas";
    canvas.setAttribute("aria-hidden", "true");
    var gl = null, prog = null, U = {};
    var lost = false, ready = false;
    var colors = { bg: [1, 1, 1], ink: [0, 0, 0], accent: [1, 0.4, 0.2], lines: 0.1, glow: 0.15 };
    var time = 0, last = 0, fRaf = 0;
    var mouse = { x: 0.76, y: 0.5 }, target = { x: 0.76, y: 0.5 };
    var probe = document.createElement("canvas").getContext("2d");

    function rgb(name) {
      var v = getComputedStyle(root).getPropertyValue(name).trim();
      if (!probe || !v) return [0, 0, 0];
      probe.fillStyle = "#000";
      probe.fillStyle = v;                       // normalises any CSS colour
      var s = probe.fillStyle;
      if (s.charAt(0) === "#") {
        return [parseInt(s.substr(1, 2), 16) / 255, parseInt(s.substr(3, 2), 16) / 255, parseInt(s.substr(5, 2), 16) / 255];
      }
      var n = s.match(/[\d.]+/g) || [0, 0, 0];
      return [n[0] / 255, n[1] / 255, n[2] / 255];
    }
    function num(name, fallback) {
      var v = parseFloat(getComputedStyle(root).getPropertyValue(name));
      return isFinite(v) ? v : fallback;
    }
    function readColors() {
      colors.bg = rgb("--bg");
      colors.ink = rgb("--ink-2");
      colors.accent = rgb("--accent");
      colors.lines = num("--fx-lines", 0.1);
      colors.glow = num("--fx-glow", 0.15);
    }

    function shader(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    }
    function setup() {
      var vs = shader(gl.VERTEX_SHADER, VERT), fs = shader(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      gl.useProgram(prog);
      var buf = gl.createBuffer();                         // one triangle covers the screen
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, "a");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      ["uRes", "uTime", "uMouse", "uBg", "uInk", "uAccent", "uLines", "uGlow"].forEach(function (n) {
        U[n] = gl.getUniformLocation(prog, n);
      });
      return true;
    }

    function resize() {
      var dpr = Math.min(FX.maxDpr, window.devicePixelRatio || 1);
      var w = Math.max(1, Math.round(hero.clientWidth * dpr));
      var h = Math.max(1, Math.round(hero.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        if (gl) gl.viewport(0, 0, w, h);
        draw();                                            // resizing clears the canvas
      }
    }

    function draw() {
      if (!gl || lost || !prog) return;
      gl.uniform2f(U.uRes, canvas.width, canvas.height);
      gl.uniform1f(U.uTime, time);
      gl.uniform2f(U.uMouse, mouse.x, mouse.y);
      gl.uniform3fv(U.uBg, colors.bg);
      gl.uniform3fv(U.uInk, colors.ink);
      gl.uniform3fv(U.uAccent, colors.accent);
      gl.uniform1f(U.uLines, colors.lines);
      gl.uniform1f(U.uGlow, colors.glow);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!ready) {
        ready = true;
        canvas.classList.add("is-ready");
        root.classList.add("fx-gl");
      }
    }

    function running() { return ready && heroVisible && !document.hidden && !vt && !lost; }

    function frame(now) {
      fRaf = 0;
      if (!running()) { last = 0; return; }
      fRaf = requestAnimationFrame(frame);
      var dt = last ? now - last : 1000 / FX.fps;
      if (dt < 1000 / FX.fps - 2) return;                  // frame cap
      dt = Math.min(dt, 100);
      last = now;
      time = (time + dt / 1000) % 3600;
      mouse.x = approach(mouse.x, target.x, dt, FX.fieldEase);
      mouse.y = approach(mouse.y, target.y, dt, FX.fieldEase);
      draw();
    }
    function play() { if (!fRaf && running()) fRaf = requestAnimationFrame(frame); }
    function pause() { if (fRaf) cancelAnimationFrame(fRaf); fRaf = 0; last = 0; }

    // ---- Init ----
    try {
      gl = canvas.getContext("webgl", {
        alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: "low-power"
      });
    } catch (e) { gl = null; }
    if (!gl || !setup()) return null;                      // the static CSS field stays

    hero.insertBefore(canvas, hero.firstChild);
    canvas.addEventListener("webglcontextlost", function (e) {
      e.preventDefault();
      lost = true;
      pause();
      canvas.classList.remove("is-ready");
      root.classList.remove("fx-gl");
    });
    canvas.addEventListener("webglcontextrestored", function () {
      lost = false;
      ready = false;
      if (setup()) { resize(); draw(); play(); }
    });

    readColors();
    resize();
    draw();
    if (window.ResizeObserver) new ResizeObserver(resize).observe(hero);
    else window.addEventListener("resize", resize, { passive: true });

    return {
      play: play,
      pause: pause,
      // New colours drawn at once, so a theme snapshot never shows the old palette
      recolor: function () { readColors(); draw(); },
      point: function (clientX, clientY, inside) {
        if (!inside) { target.x = 0.76; target.y = 0.5; return; }
        var r = hero.getBoundingClientRect();
        target.x = clamp((clientX - r.left) / r.width, 0, 1);
        target.y = clamp(1 - (clientY - r.top) / r.height, 0, 1);
      }
    };
  })();

  /* ======================================================================
     2. Kinetic headline
     ====================================================================== */
  var title = hero.querySelector(".hero__title");
  var letters = [];
  var landed = false;
  var baseWeight = 400;

  function splitTitle() {
    if (!title) { root.classList.remove("fx-pending"); return; }
    var text = title.textContent.replace(/\s+/g, " ").trim();
    title.setAttribute("aria-label", text);                // screen readers get the real sentence
    var frag = document.createDocumentFragment();
    var inners = [];
    text.split(" ").forEach(function (word, i) {
      if (i) frag.appendChild(document.createTextNode(" "));
      var w = document.createElement("span");
      w.className = "fx-word";
      w.setAttribute("aria-hidden", "true");
      var inner = document.createElement("span");
      inner.className = "fx-word__in";
      inner.style.setProperty("--w", String(i));
      Array.from(word).forEach(function (ch) {
        var c = document.createElement("span");
        c.className = "fx-ch";
        c.textContent = ch;
        inner.appendChild(c);
        letters.push({ el: c, x: 0, y: 0, g: 0, w: -1 });
      });
      w.appendChild(inner);
      frag.appendChild(w);
      inners.push(inner);
    });
    title.textContent = "";
    title.appendChild(frag);
    title.classList.add("is-split");
    root.classList.remove("fx-pending");
    baseWeight = parseFloat(getComputedStyle(title).fontWeight) || 400;

    var land = function () {
      if (landed) return;
      landed = true;
      title.classList.add("is-landed");
      measureLetters();
    };
    // Ran after the CSS failsafe already showed the headline: no second reveal
    if (performance.now() > 1100) { land(); return; }
    var lastInner = inners[inners.length - 1];
    if (lastInner) lastInner.addEventListener("animationend", land, { once: true });
    setTimeout(land, 120 + inners.length * 70 + 1400);    // safety net
  }

  function measureLetters() {
    var sy = window.scrollY, sx = window.scrollX;
    for (var i = 0; i < letters.length; i++) {
      var r = letters[i].el.getBoundingClientRect();
      letters[i].x = r.left + r.width / 2 + sx;
      letters[i].y = r.top + r.height / 2 + sy;
    }
  }

  tasks.push(function letterTask(dt) {
    if (!landed || !letters.length) return false;
    var busy = false;
    var R = FX.letterRadius, sx = window.scrollX, sy = window.scrollY;
    var on = pointer.active && heroVisible && fine.matches;
    for (var i = 0; i < letters.length; i++) {
      var L = letters[i];
      var target = 0;
      if (on) {
        var dx = pointer.x - (L.x - sx), dy = pointer.y - (L.y - sy);
        target = Math.exp(-(dx * dx + dy * dy) / (R * R));
      }
      L.g = approach(L.g, target, dt, 160);
      if (Math.abs(L.g - target) > 0.003) busy = true;
      var wgt = Math.round(baseWeight + FX.letterWeight * L.g);
      if (wgt !== L.w) {
        L.w = wgt;
        if (L.g < 0.004) {                                   // fully relaxed: back to CSS
          L.el.style.fontWeight = "";
          L.el.style.letterSpacing = "";
        } else {
          L.el.style.fontWeight = String(wgt);
          L.el.style.letterSpacing = (FX.letterTrack * L.g).toFixed(4) + "em";
        }
      }
    }
    return busy;
  });

  /* ======================================================================
     3. Magnetic buttons and tilted glass
     ====================================================================== */
  var magnets = [], tilts = [];

  function collect() {
    document.querySelectorAll("#hero .btn--primary, .sx-cta__button").forEach(function (el) {
      if (el.hasAttribute("data-fx-magnet")) return;
      el.setAttribute("data-fx-magnet", "");
      magnets.push({ el: el, x: 0, y: 0, tx: 0, ty: 0 });
    });
    document.querySelectorAll("#hero .hero-panel, .sx-preview").forEach(function (el) {
      if (el.hasAttribute("data-fx-tilt")) return;
      el.setAttribute("data-fx-tilt", "");
      tilts.push({ el: el, rx: 0, ry: 0, g: 0, trx: 0, try_: 0, tg: 0, mx: 50, my: 0 });
    });
  }

  function aim(clientX, clientY, inside) {
    for (var i = 0; i < magnets.length; i++) {
      var m = magnets[i];
      m.tx = m.ty = 0;
      if (!inside) continue;
      var r = m.el.getBoundingClientRect();
      var cx = r.left + r.width / 2 - m.x, cy = r.top + r.height / 2 - m.y;   // centre at rest
      var dx = clientX - cx, dy = clientY - cy;
      if (Math.abs(dx) < r.width / 2 + FX.magnetReach && Math.abs(dy) < r.height / 2 + FX.magnetReach) {
        m.tx = clamp(dx * FX.magnetPull, -FX.magnetMax, FX.magnetMax);
        m.ty = clamp(dy * FX.magnetPull, -FX.magnetMax, FX.magnetMax);
      }
    }
    for (var j = 0; j < tilts.length; j++) {
      var t = tilts[j];
      t.trx = t.try_ = t.tg = 0;
      if (!inside) continue;
      var b = t.el.getBoundingClientRect();
      if (clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom && b.width && b.height) {
        var px = (clientX - b.left) / b.width, py = (clientY - b.top) / b.height;
        t.trx = (0.5 - py) * 2 * FX.tiltMax;
        t.try_ = (px - 0.5) * 2 * FX.tiltMax;
        t.tg = 1;
        t.mx = px * 100;
        t.my = py * 100;
      }
    }
  }

  tasks.push(function magnetTask(dt) {
    var busy = false;
    for (var i = 0; i < magnets.length; i++) {
      var m = magnets[i];
      m.x = approach(m.x, m.tx, dt, 140);
      m.y = approach(m.y, m.ty, dt, 140);
      var settled = Math.abs(m.x - m.tx) < 0.05 && Math.abs(m.y - m.ty) < 0.05;
      if (!settled) busy = true;
      if (settled && m.tx === 0 && m.ty === 0) { m.x = m.y = 0; m.el.style.translate = ""; }
      else m.el.style.translate = m.x.toFixed(2) + "px " + m.y.toFixed(2) + "px";
    }
    return busy;
  });

  tasks.push(function tiltTask(dt) {
    var busy = false;
    for (var i = 0; i < tilts.length; i++) {
      var t = tilts[i];
      t.rx = approach(t.rx, t.trx, dt, 180);
      t.ry = approach(t.ry, t.try_, dt, 180);
      t.g = approach(t.g, t.tg, dt, 220);
      var settled = Math.abs(t.rx - t.trx) < 0.02 && Math.abs(t.ry - t.try_) < 0.02 && Math.abs(t.g - t.tg) < 0.01;
      if (!settled) busy = true;
      var s = t.el.style;
      if (settled && t.tg === 0) {
        t.rx = t.ry = t.g = 0;
        s.transform = "";
        s.removeProperty("--fx-glare");
      } else {
        s.transform = "perspective(1000px) rotateX(" + t.rx.toFixed(3) + "deg) rotateY(" + t.ry.toFixed(3) + "deg)";
        s.setProperty("--fx-mx", t.mx.toFixed(1) + "%");
        s.setProperty("--fx-my", t.my.toFixed(1) + "%");
        s.setProperty("--fx-glare", t.g.toFixed(3));
      }
    }
    return busy;
  });

  /* ======================================================================
     4. Nav: hide on scroll down, show on scroll up, intensify, progress
     ====================================================================== */
  var nav = document.querySelector(".site-nav");
  var bar = nav && nav.querySelector(".nav-progress");
  var lastY = window.scrollY, navQueued = false;

  function updateNav() {
    navQueued = false;
    if (!nav) return;
    var y = window.scrollY;
    var max = Math.max(1, root.scrollHeight - window.innerHeight);   // read before writes
    var navH = nav.offsetHeight;
    var dy = y - lastY;
    // Only keyboard focus pins the nav (a mouse click on the toggle must not)
    var hold = document.querySelector("dialog[open]");
    try { hold = hold || nav.querySelector(":focus-visible"); } catch (e) { /* old browser */ }
    if (y < navH * FX.navHideAfter || hold) { nav.classList.remove("is-hidden"); lastY = y; }
    else if (dy > FX.navDelta) { nav.classList.add("is-hidden"); lastY = y; }
    else if (dy < -FX.navDelta) { nav.classList.remove("is-hidden"); lastY = y; }
    nav.classList.toggle("is-scrolled", y > 8);
    if (bar) bar.style.transform = "scaleX(" + clamp(y / max, 0, 1).toFixed(4) + ")";
  }
  function queueNav() {
    if (!navQueued) { navQueued = true; requestAnimationFrame(updateNav); }
  }

  /* ======================================================================
     Wiring
     ====================================================================== */
  window.addEventListener("pointermove", function (e) {
    if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
    if (field) {
      var r = hero.getBoundingClientRect();
      field.point(e.clientX, e.clientY, e.clientY >= r.top && e.clientY <= r.bottom);
    }
    if (fine.matches) aim(e.clientX, e.clientY, true);
    kick();
  }, { passive: true });

  document.addEventListener("pointerout", function (e) {
    if (e.relatedTarget) return;                           // still inside the page
    pointer.active = false;
    if (field) field.point(0, 0, false);
    aim(0, 0, false);
    kick();
  });

  window.addEventListener("scroll", function () {
    queueNav();
    if (pointer.active) kick();                            // letters move under a still cursor
  }, { passive: true });
  if (nav) nav.addEventListener("focusin", function () { nav.classList.remove("is-hidden"); });

  window.addEventListener("resize", function () {
    if (landed) measureLetters();
    queueNav();
  }, { passive: true });

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      heroVisible = entries[entries.length - 1].isIntersecting;
      if (field) { if (heroVisible) field.play(); else field.pause(); }
    }).observe(hero);
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { if (field) field.pause(); }
    else { if (field) field.play(); kick(); }
  });

  // Theme transitions: freeze everything while the venom runs
  document.addEventListener("orbix:vt-start", function () {
    vt = true;
    if (field) field.pause();
  });
  document.addEventListener("orbix:theme", function () {
    if (field) field.recolor();                            // sync: lands in the new snapshot
  });
  document.addEventListener("orbix:vt-end", function () {
    vt = false;
    if (field) { field.recolor(); field.play(); }
    kick();
  });

  document.addEventListener("orbix:sections-ready", function () { collect(); queueNav(); });
  window.addEventListener("load", function () {
    if (landed) measureLetters();
    queueNav();
  });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { if (landed) measureLetters(); });
  }

  // ---- Start ----
  splitTitle();
  collect();
  queueNav();
  if (field) field.play();

  window.Orbix = Object.assign(window.Orbix || {}, {
    fx: { enabled: true, webgl: !!field, knobs: FX }
  });
})();
