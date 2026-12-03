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

  /* ---------- Contour field tuning (adjust freely) ---------- */
  var LINE_VISIBILITY = 0.5;   // peak contour opacity over the open field, 0..1 (accent colour)
  var LINE_WIDTH_PX = 1.25;    // contour width in CSS pixels; index contours are ~1.9x wider
  var INDEX_LINE_EVERY = 5;    // every Nth contour is a thicker, brighter index contour
  var CURSOR_RADIUS = 0.16;    // radius of the cursor hill, as a share of the hero height
  var CURSOR_STRENGTH = 2.2;   // height of the cursor hill, in contour intervals (0 = off)
  var RIPPLE_STRENGTH = 1;     // strength of the click/tap ripple (0 = off)
  var RIPPLE_SPEED = 0.55;     // ripple travel speed, in hero heights per second
  var DRIFT_SPEED = 1;         // ambient drift speed multiplier (0 = still)
  var TEXT_SAFE_DIM = 0.3;     // line opacity multiplier under the text and the panel (an AA cap also applies)

  var root = document.documentElement;
  var hero = document.getElementById("hero");
  if (root.getAttribute("data-fx") !== "on" || !hero) {
    root.classList.remove("fx-pending");
    return;
  }

  /* ---------- Knobs ---------- */
  var FX = {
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
     1. Topographic contour field (WebGL1, one fullscreen triangle)

     Height field h(x, y) = distance rings around the panel (domain-warped by
     fBm) - slow outward drift + a cursor hill + click ripples. Contours are the
     integer levels of h, drawn with a constant on-screen width using
     fwidth() (OES_standard_derivatives) or an analytic estimate without it.
     Every INDEX_LINE_EVERY-th contour is an index contour (thicker, brighter).
     Under the text column and the hero panel a soft mask dims the lines and
     caps the total accent so text keeps AA contrast (cap computed from the
     theme tokens at runtime).

     Fallback chain: contour shader (+derivatives) -> contour shader (no
     derivatives) -> the previous shader (FRAG_LEGACY, unchanged) -> the static
     CSS field in hero-fx.css. One console.warn with the info logs on failure.
     ====================================================================== */
  var field = (function () {
    var VERT = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

    // The previous, known-good shader: first fallback, kept exactly as it was
    var FRAG_LEGACY = [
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

    var FRAG_CONTOUR = [
      "#ifdef GL_FRAGMENT_PRECISION_HIGH",
      "precision highp float;",
      "#else",
      "precision mediump float;",
      "#endif",
      "uniform vec2 uRes;uniform float uTime;uniform float uDrift;uniform float uScroll;",
      "uniform vec2 uHill;uniform float uHillAmp;uniform float uHillOn;uniform float uHillR;",
      "uniform vec4 uRip[4];uniform float uRipK;",
      "uniform vec3 uBg;uniform vec3 uAccent;",
      "uniform float uVis;uniform float uGlow;uniform float uWidth;uniform float uIndex;",
      "uniform vec4 uSafeA;uniform vec4 uSafeB;uniform float uFeather;uniform float uSafeDim;uniform float uSafeCap;",
      "float hash(vec2 p){p=fract(p*vec2(234.34,435.345));p+=dot(p,p+34.23);return fract(p.x*p.y);}",
      "float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);",
      " return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),u.x),u.y);}",
      "float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}",
      // soft rounded-rect mask in canvas pixels: 1 inside, fading to 0 over uFeather px outside
      "float safeBox(vec4 r){",
      " if(r.z<=r.x)return 0.;",
      " vec2 c=(r.xy+r.zw)*.5;vec2 hs=(r.zw-r.xy)*.5;",
      " vec2 q=abs(gl_FragCoord.xy-c)-hs;",
      " float dd=length(max(q,0.))+min(max(q.x,q.y),0.);",
      " return 1.-smoothstep(0.,uFeather,dd);",
      "}",
      "void main(){",
      " vec2 uv=gl_FragCoord.xy/uRes;float asp=uRes.x/uRes.y;",
      " vec2 s=vec2(uv.x*asp,uv.y);",                                // screen space (pointer, ripples)
      " vec2 p=s+vec2(0.,uScroll);",                                 // field space (scroll parallax)
      " vec2 c=vec2(asp*.76,.5+uScroll);",                           // ring centre near the panel
      " float t=uTime;",
      " vec2 q=vec2(fbm(p*1.6+vec2(0.,t*.03)),fbm(p*1.6+vec2(5.2,-t*.025)));",
      " vec2 w=p+(q-.5)*.45;",                                       // ink-like domain warp
      " float d=length(w-c);",
      " vec2 hv=s-vec2(uHill.x*asp,uHill.y);float hd2=dot(hv,hv);",
      " float h=d*14.-uDrift+uHillAmp*exp(-hd2/(uHillR*uHillR));",   // rings + cursor hill
      " float flash=0.;",
      " for(int i=0;i<4;i++){",                                      // constant bound: up to 4 ripples
      "  vec4 r=uRip[i];",
      "  if(r.w>0.){",
      "   vec2 rv=s-vec2(r.x*asp,r.y);",
      "   float fr=length(rv)-r.z*uRipK;",
      "   float env=exp(-fr*fr*90.)*exp(-r.z*1.4)*r.w;",
      "   h+=env*sin(fr*55.)*.9;flash+=env;",
      "  }",
      " }",
      " float g=fract(h);float du=min(g,1.-g);",                     // distance to the nearest contour, in levels
      "#ifdef HAS_DERIV",
      " float fw=max(fwidth(h),.0001);",
      "#else",
      " float fw=14.*1.25/uRes.y;",                                  // analytic: |grad h| ~ 14 levels per height
      "#endif",
      " float dpx=du/fw;",                                           // ... in device pixels
      " float isIdx=1.-step(.5,mod(floor(h+.5),uIndex));",
      " float wpx=uWidth*(1.+.9*isIdx);",
      " float line=1.-smoothstep(wpx*.5-.5,wpx*.5+.5,dpx);",
      "#ifdef HAS_DERIV",
      " line*=1.-smoothstep(.3,.6,fw);",                             // lines closer than ~2px fade: no moire
      "#endif",
      " float near=uHillOn*exp(-hd2/(uHillR*uHillR*2.25));",
      " float halo=exp(-dpx*dpx/(wpx*wpx*6.))*near*.45;",            // soft glow on lines near the cursor
      " float fade=.55+.45*(1.-smoothstep(.15,1.45,d))*smoothstep(0.,.22,uv.y);",
      " float a=max(line*(1.+.6*isIdx),halo)*uVis*fade*(1.+near*.6+flash*1.5);",
      " a=clamp(a,0.,1.);",
      " float glow=exp(-d*d*3.2)*(.55+.45*fbm(w*2.2+t*.05))+.5*uHillOn*exp(-hd2*14.);",
      " float gA=clamp(glow*uGlow*smoothstep(0.,.35,uv.y),0.,1.);",
      " float m=max(safeBox(uSafeA),safeBox(uSafeB));",
      " float cap=clamp(1.-(1.-uSafeCap)/max(1.-gA,.001),0.,1.);",   // total accent under text stays <= uSafeCap
      " a=mix(a,min(a*uSafeDim,cap),m);",
      " vec3 col=mix(uBg,uAccent,gA);",
      " col=mix(col,uAccent,a);",
      " col+=(hash(gl_FragCoord.xy+fract(t))-.5)/255.;",             // dither: no banding
      " gl_FragColor=vec4(col,1.);",
      "}"
    ].join("\n");
    function contourSource(derivatives) {
      return (derivatives ? "#extension GL_OES_standard_derivatives : enable\n#define HAS_DERIV 1\n" : "") + FRAG_CONTOUR;
    }

    var canvas = document.createElement("canvas");
    canvas.className = "hero-fx-canvas";
    canvas.setAttribute("aria-hidden", "true");
    var gl = null, prog = null, shaders = [], buffer = null, mode = "", U = {};
    var lost = false, ready = false, disposed = false, warned = false;
    var colors = { bg: [0, 0, 0], ink: [0, 0, 0], accent: [0, 0, 0], lines: 0.1, glow: 0.15, cap: 0.25 };
    var clock = 0, last = 0, fRaf = 0, lastInput = -1e9;
    var hill = { x: 0.76, y: 0.5, sx: 0.76, sy: 0.5, tx: 0.76, ty: 0.5, amp: 0, on: false };
    var ripples = [];                                     // { x, y, age, s } in hero uv (y up)
    var parallax = 0, parallaxTarget = 0, energy = 0, scrollLast = window.scrollY;
    var scale = 1, emaDt = 16, slowFrames = 0, fastFrames = 0;
    var safeA = [0, 0, 0, 0], safeB = [0, 0, 0, 0];
    var ripBuf = new Float32Array(16);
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
    // WCAG contrast of two sRGB colours (0..1 channels)
    function lum(c) {
      var v = c.map(function (x) { return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
      return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    }
    function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
    // Largest share of accent behind the hero text that keeps 4.5:1 for every text colour
    function aaCap(bg, accent, texts) {
      var lo = 0, hi = 1;
      for (var k = 0; k < 24; k++) {
        var m = (lo + hi) / 2, mixed = [0, 1, 2].map(function (i) { return accent[i] * m + bg[i] * (1 - m); });
        var ok = texts.every(function (tc) { return contrast(tc, mixed) >= 4.5; });
        if (ok) lo = m; else hi = m;
      }
      return lo * 0.85;                          // margin for dither and anti-aliasing
    }
    function readColors() {
      colors.bg = rgb("--bg");
      colors.ink = rgb("--ink-2");                // legacy shader only
      colors.accent = rgb("--accent");
      colors.lines = num("--fx-lines", 0.1);      // legacy shader only
      colors.glow = num("--fx-glow", 0.15);
      colors.cap = aaCap(colors.bg, colors.accent, [rgb("--ink"), rgb("--ink-2")]);
    }

    // ---- Shader programs: compile, check, fall back ----
    function compile(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return { shader: sh };
      var log = gl.getShaderInfoLog(sh) || "compile failed";
      gl.deleteShader(sh);
      return { log: log };
    }
    function link(fragSrc) {
      var v = compile(gl.VERTEX_SHADER, VERT);
      if (!v.shader) return { log: v.log };
      var f = compile(gl.FRAGMENT_SHADER, fragSrc);
      if (!f.shader) { gl.deleteShader(v.shader); return { log: f.log }; }
      var pr = gl.createProgram();
      gl.attachShader(pr, v.shader);
      gl.attachShader(pr, f.shader);
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) {
        var log = gl.getProgramInfoLog(pr) || "link failed";
        gl.deleteProgram(pr); gl.deleteShader(v.shader); gl.deleteShader(f.shader);
        return { log: log };
      }
      return { program: pr, shaders: [v.shader, f.shader] };
    }
    function releaseGL() {
      if (!gl) return;
      if (prog) gl.deleteProgram(prog);
      shaders.forEach(function (sh) { gl.deleteShader(sh); });
      if (buffer) gl.deleteBuffer(buffer);
      prog = null; shaders = []; buffer = null; mode = ""; U = {};
    }
    var LEGACY_UNIFORMS = ["uRes", "uTime", "uMouse", "uBg", "uInk", "uAccent", "uLines", "uGlow"];
    var CONTOUR_UNIFORMS = ["uRes", "uTime", "uDrift", "uScroll", "uHill", "uHillAmp", "uHillOn", "uHillR", "uRip", "uRipK",
      "uBg", "uAccent", "uVis", "uGlow", "uWidth", "uIndex", "uSafeA", "uSafeB", "uFeather", "uSafeDim", "uSafeCap"];
    function setup() {
      releaseGL();
      var derivatives = !!gl.getExtension("OES_standard_derivatives");
      var attempts = [];
      if (derivatives) attempts.push(["contour", contourSource(true)]);
      attempts.push(["contour", contourSource(false)]);
      attempts.push(["legacy", FRAG_LEGACY]);
      var logs = [];
      for (var i = 0; i < attempts.length && !prog; i++) {
        var r = link(attempts[i][1]);
        if (r.program) { prog = r.program; shaders = r.shaders; mode = attempts[i][0]; }
        else logs.push((i === 0 && derivatives ? "contour (derivatives)" : attempts[i][0]) + ": " + r.log);
      }
      if (logs.length && !warned) {
        warned = true;
        console.warn("[hero-fx] " + (prog ? "contour shader failed, using the " + mode + " shader" :
          "no shader compiled, keeping the static CSS field") + "\n" + logs.join("\n"));
      }
      if (!prog) return false;
      gl.useProgram(prog);
      buffer = gl.createBuffer();                        // one triangle covers the screen
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, "a");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      (mode === "legacy" ? LEGACY_UNIFORMS : CONTOUR_UNIFORMS).forEach(function (n) {
        U[n] = gl.getUniformLocation(prog, n);
      });
      return true;
    }

    // ---- Sizes: DPR capped at 2, times the adaptive scale ----
    function pxPerCss() { return canvas.width / Math.max(1, hero.clientWidth); }
    function measureSafe() {
      var hr = hero.getBoundingClientRect();
      if (!hr.width || !hr.height) return;
      var k = canvas.width / hr.width, pad = 16;
      function toCanvas(rects) {
        var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        rects.forEach(function (r) {
          if (!r || !r.width || !r.height) return;
          x0 = Math.min(x0, r.left); x1 = Math.max(x1, r.right); y0 = Math.min(y0, r.top); y1 = Math.max(y1, r.bottom);
        });
        if (x0 === Infinity) return [0, 0, 0, 0];
        // canvas pixels, origin bottom-left (gl_FragCoord)
        return [(x0 - pad - hr.left) * k, (hr.bottom - y1 - pad) * k, (x1 + pad - hr.left) * k, (hr.bottom - y0 + pad) * k];
      }
      var text = ["#hero .hero__title", "#hero .hero__sub", "#hero .hero__actions"].map(function (sel) {
        var el = document.querySelector(sel);
        return el && el.getBoundingClientRect();
      });
      var panel = document.querySelector("#hero .hero-panel");
      safeA = toCanvas(text);
      safeB = toCanvas([panel && panel.getBoundingClientRect()]);
    }
    function resize() {
      var dpr = Math.min(2, window.devicePixelRatio || 1) * scale;
      var w = Math.max(1, Math.round(hero.clientWidth * dpr));
      var h = Math.max(1, Math.round(hero.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        if (gl) gl.viewport(0, 0, w, h);
      }
      measureSafe();
      draw();                                            // resizing clears the canvas
    }
    // Lower the internal resolution while frames stay slow; recover when they are fast again
    function adapt(dt, active) {
      var budget = active ? 20 : 1000 / 30 * 1.3;
      emaDt = emaDt * 0.9 + dt * 0.1;
      if (emaDt > budget) {
        if (++slowFrames > 45 && scale > 0.5) { scale = Math.max(0.5, scale * 0.85); slowFrames = 0; resize(); }
      } else slowFrames = 0;
      if (emaDt < budget * 0.7) {
        if (++fastFrames > 300 && scale < 1) { scale = Math.min(1, scale / 0.85); fastFrames = 0; resize(); }
      } else fastFrames = 0;
    }

    function draw() {
      if (!gl || lost || !prog || disposed) return;
      gl.uniform2f(U.uRes, canvas.width, canvas.height);
      if (mode === "legacy") {
        gl.uniform1f(U.uTime, clock);
        gl.uniform2f(U.uMouse, hill.x, hill.y);
        gl.uniform3fv(U.uBg, colors.bg);
        gl.uniform3fv(U.uInk, colors.ink);
        gl.uniform3fv(U.uAccent, colors.accent);
        gl.uniform1f(U.uLines, colors.lines);
        gl.uniform1f(U.uGlow, colors.glow);
      } else {
        var k = pxPerCss(), every = Math.max(1, Math.round(INDEX_LINE_EVERY));
        for (var i = 0; i < 4; i++) {
          var r = ripples[i];
          ripBuf[i * 4] = r ? r.x : 0; ripBuf[i * 4 + 1] = r ? r.y : 0;
          ripBuf[i * 4 + 2] = r ? r.age : 0; ripBuf[i * 4 + 3] = r ? r.s : 0;
        }
        gl.uniform1f(U.uTime, clock);
        gl.uniform1f(U.uDrift, (clock * 0.18) % every);    // wraps on an index line: seamless, mediump-safe
        gl.uniform1f(U.uScroll, parallax);
        gl.uniform2f(U.uHill, hill.x, hill.y);
        gl.uniform1f(U.uHillAmp, hill.amp);
        gl.uniform1f(U.uHillOn, CURSOR_STRENGTH > 0 ? clamp(hill.amp / CURSOR_STRENGTH, 0, 1) : 0);
        gl.uniform1f(U.uHillR, Math.max(0.01, CURSOR_RADIUS));
        gl.uniform4fv(U.uRip, ripBuf);
        gl.uniform1f(U.uRipK, RIPPLE_SPEED);
        gl.uniform3fv(U.uBg, colors.bg);
        gl.uniform3fv(U.uAccent, colors.accent);
        gl.uniform1f(U.uVis, LINE_VISIBILITY * (1 + 0.35 * energy));
        gl.uniform1f(U.uGlow, colors.glow);
        gl.uniform1f(U.uWidth, LINE_WIDTH_PX * k);
        gl.uniform1f(U.uIndex, every);
        gl.uniform4f(U.uSafeA, safeA[0], safeA[1], safeA[2], safeA[3]);
        gl.uniform4f(U.uSafeB, safeB[0], safeB[1], safeB[2], safeB[3]);
        gl.uniform1f(U.uFeather, 56 * k);
        gl.uniform1f(U.uSafeDim, TEXT_SAFE_DIM);
        gl.uniform1f(U.uSafeCap, colors.cap);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!ready) {
        ready = true;
        canvas.classList.add("is-ready");
        root.classList.add("fx-gl");
      }
    }

    function running() { return ready && heroVisible && !document.hidden && !vt && !lost && !disposed; }

    function frame(now) {
      fRaf = 0;
      if (!running()) { last = 0; return; }
      fRaf = requestAnimationFrame(frame);
      var moving = Math.abs(hill.x - hill.tx) + Math.abs(hill.y - hill.ty) > 0.002 ||
        Math.abs(hill.amp - (hill.on ? CURSOR_STRENGTH : 0)) > 0.01;
      var active = now - lastInput < 700 || ripples.length > 0 || energy > 0.02 || moving;
      var fps = active ? 60 : 30;                          // calm drift at 30 fps, interaction at 60
      var dt = last ? now - last : 1000 / fps;
      if (dt < 1000 / fps - 2) return;                     // frame cap
      dt = Math.min(dt, 100);
      if (last) adapt(dt, active);
      last = now;
      clock = (clock + dt / 1000 * DRIFT_SPEED) % 3600;
      // Two-stage smoothing: inertia, and the hill trails slightly behind the pointer
      hill.sx = approach(hill.sx, hill.tx, dt, 90);
      hill.sy = approach(hill.sy, hill.ty, dt, 90);
      hill.x = approach(hill.x, hill.sx, dt, 170);
      hill.y = approach(hill.y, hill.sy, dt, 170);
      hill.amp = approach(hill.amp, hill.on ? CURSOR_STRENGTH : 0, dt, 320);
      for (var i = ripples.length - 1; i >= 0; i--) {
        ripples[i].age += dt / 1000;
        if (ripples[i].age > 3.2) ripples.splice(i, 1);
      }
      parallax = approach(parallax, parallaxTarget, dt, 500);
      energy *= Math.exp(-dt / 700);                       // back to calm when idle
      if (energy < 0.001) energy = 0;
      draw();
    }
    function play() { if (!fRaf && running()) fRaf = requestAnimationFrame(frame); }
    function pause() { if (fRaf) cancelAnimationFrame(fRaf); fRaf = 0; last = 0; }

    function toUv(clientX, clientY) {
      var r = hero.getBoundingClientRect();
      return { x: clamp((clientX - r.left) / Math.max(1, r.width), 0, 1),
               y: clamp(1 - (clientY - r.top) / Math.max(1, r.height), 0, 1),
               inside: clientY >= r.top && clientY <= r.bottom && clientX >= r.left && clientX <= r.right };
    }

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
      prog = null; shaders = []; buffer = null; U = {};     // gone with the context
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
      remeasure: function () { measureSafe(); draw(); },
      // New colours drawn at once, so a theme snapshot never shows the old palette
      recolor: function () { readColors(); draw(); },
      // Mouse/pen hover (and touch while a finger is down): the hill follows
      point: function (clientX, clientY, inside) {
        lastInput = performance.now();
        if (!inside) { hill.on = false; hill.tx = 0.76; hill.ty = 0.5; play(); return; }
        var u = toUv(clientX, clientY);
        hill.tx = u.x; hill.ty = u.y; hill.on = true;
        play();
      },
      // Click or tap: a ripple from that point
      ripple: function (clientX, clientY) {
        if (!(RIPPLE_STRENGTH > 0)) return;
        var u = toUv(clientX, clientY);
        if (!u.inside) return;
        ripples.push({ x: u.x, y: u.y, age: 0, s: RIPPLE_STRENGTH });
        if (ripples.length > 4) ripples.shift();
        lastInput = performance.now();
        play();
      },
      release: function () { hill.on = false; lastInput = performance.now(); play(); },
      // Scroll: slow parallax, plus a little energy that decays back to calm
      scrolled: function () {
        var y = window.scrollY, dy = y - scrollLast;
        scrollLast = y;
        parallaxTarget = y * 0.00025;
        energy = Math.min(1, energy + Math.min(0.4, Math.abs(dy) * 0.003));
        play();
      },
      dispose: function () {
        if (disposed) return;
        disposed = true;
        pause();
        releaseGL();
        var ext = gl && gl.getExtension("WEBGL_lose_context");
        if (ext) ext.loseContext();
        canvas.remove();
        root.classList.remove("fx-gl");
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

  if (field) {
    hero.addEventListener("pointerdown", function (e) {
      field.ripple(e.clientX, e.clientY);
      if (e.pointerType === "touch") field.point(e.clientX, e.clientY, true);
    }, { passive: true });
    hero.addEventListener("pointermove", function (e) {
      if (e.pointerType === "touch") field.point(e.clientX, e.clientY, true);
    }, { passive: true });
    ["pointerup", "pointercancel"].forEach(function (type) {
      hero.addEventListener(type, function (e) { if (e.pointerType === "touch") field.release(); }, { passive: true });
    });
    // A full navigation releases the GL resources; BFCache keeps them
    window.addEventListener("pagehide", function (e) { if (!e.persisted) field.dispose(); });
  }

  document.addEventListener("pointerout", function (e) {
    if (e.relatedTarget) return;                           // still inside the page
    pointer.active = false;
    if (field) field.point(0, 0, false);
    aim(0, 0, false);
    kick();
  });

  window.addEventListener("scroll", function () {
    queueNav();
    if (field) field.scrolled();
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

  document.addEventListener("orbix:sections-ready", function () { collect(); queueNav(); if (field) field.remeasure(); });
  window.addEventListener("load", function () {
    if (landed) measureLetters();
    queueNav();
    if (field) field.remeasure();
  });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { if (landed) measureLetters(); if (field) field.remeasure(); });
  }

  // ---- Start ----
  splitTitle();
  collect();
  queueNav();
  if (field) field.play();

  window.Orbix = Object.assign(window.Orbix || {}, {
    fx: { enabled: true, webgl: !!field, knobs: FX }   // contour tuning lives in the constants at the top
  });
})();
