(() => {
  'use strict';

  const canvas = document.getElementById('bg-shader-canvas');
  const REDUCED_MOTION =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    energy: 0.22,
    exclusive: 0.0,
    speedTest: 0.0,
    boost: 0.0,
    lightMode: document.documentElement.getAttribute('data-theme') === 'light' ? 1.0 : 0.0,
  };

  window.__bxShader = {
    setExclusive(active) {
      state.exclusive = active ? 1.0 : 0.0;
      state.boost = Math.min(1.25, Math.max(state.boost, active ? 0.95 : 0.45));
    },
    setSpeedTest(active, intensity = 0.85) {
      state.speedTest = active ? Math.max(0.25, Math.min(1.2, intensity)) : 0.0;
      if (active) {
        state.boost = Math.min(1.25, Math.max(state.boost, 0.75));
      }
    },
    setEnergy(val) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        state.energy = Math.max(0.08, Math.min(1.4, val));
      }
    },
    pulse(amount = 0.55) {
      if (typeof amount === 'number' && Number.isFinite(amount)) {
        state.boost = Math.min(1.3, Math.max(state.boost, amount));
      }
    },
    setTheme(theme) {
      state.lightMode = theme === 'light' ? 1.0 : 0.0;
    },
  };

  let resolveReady;
  let readyResolved = false;
  window.BandwidthXBgReady = new Promise((resolve) => {
    resolveReady = resolve;
  });

  function markReady() {
    if (readyResolved) return;
    readyResolved = true;
    resolveReady();
  }

  const readyFallbackTimer = setTimeout(markReady, 900);

  if (!canvas) {
    clearTimeout(readyFallbackTimer);
    markReady();
    return;
  }

  const MAX_DPR = 1.75;
  let width = 1;
  let height = 1;
  let dpr = 1;
  let rafId = 0;
  let paused = false;
  const startTime = performance.now();

  const pointer = {
    tx: 0.5,
    ty: 0.56,
    x: 0.5,
    y: 0.56,
    activeTarget: 0.0,
    active: 0.0,
  };

  const scrollState = {
    y: window.scrollY || 0,
    smoothY: window.scrollY || 0,
    vel: 0.0,
  };

  let smoothEnergy = state.energy;
  let smoothExclusive = state.exclusive;
  let smoothSpeedTest = state.speedTest;
  let smoothBoost = 0.0;
  let smoothLight = state.lightMode;

  window.addEventListener(
    'pointermove',
    (ev) => {
      if (ev.pointerType === 'touch') return;
      pointer.tx = Math.max(0, Math.min(1, ev.clientX / Math.max(1, window.innerWidth)));
      pointer.ty = Math.max(0, Math.min(1, 1.0 - ev.clientY / Math.max(1, window.innerHeight)));
      pointer.activeTarget = 1.0;
    },
    { passive: true },
  );

  window.addEventListener(
    'pointerleave',
    () => {
      pointer.activeTarget = 0.0;
    },
    { passive: true },
  );

  window.addEventListener(
    'scroll',
    () => {
      scrollState.y = window.scrollY || 0;
    },
    { passive: true },
  );

  function stepSignals() {
    if (state.boost > 0.002) {
      state.boost *= 0.92;
    } else {
      state.boost = 0.0;
    }

    pointer.x += (pointer.tx - pointer.x) * 0.06;
    pointer.y += (pointer.ty - pointer.y) * 0.06;
    pointer.active += (pointer.activeTarget - pointer.active) * 0.05;

    const prevSmoothY = scrollState.smoothY;
    scrollState.smoothY += (scrollState.y - scrollState.smoothY) * 0.075;
    const instantVel = (scrollState.smoothY - prevSmoothY) / Math.max(1, height);
    scrollState.vel += (instantVel * 18.0 - scrollState.vel) * 0.12;

    smoothEnergy += (state.energy - smoothEnergy) * 0.08;
    smoothExclusive += (state.exclusive - smoothExclusive) * 0.09;
    smoothSpeedTest += (state.speedTest - smoothSpeedTest) * 0.1;
    smoothBoost += (state.boost - smoothBoost) * 0.15;
    smoothLight += (state.lightMode - smoothLight) * 0.09;
  }

  // =========================================================================
  // WEBGL1 FRAGMENT SHADER — CRIMSON-OBSIDIAN FIBER & PACKET CURRENTS
  // =========================================================================
  const VERT_SRC = `
    attribute vec2 a_pos;
    void main() {
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;

  const FRAG_SRC = `
    precision highp float;

    uniform vec2 u_res;
    uniform float u_time;
    uniform vec2 u_mouse;
    uniform float u_mouseActive;
    uniform float u_scroll;
    uniform float u_scrollVel;
    uniform float u_energy;
    uniform float u_exclusive;
    uniform float u_speedTest;
    uniform float u_boost;
    uniform float u_light;

    float hash21(vec2 p) {
      p = fract(p * vec2(127.31, 311.73));
      p += dot(p, p + 43.17);
      return fract(p.x * p.y);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    }

    mat2 rot2(float a) {
      float c = cos(a);
      float s = sin(a);
      return mat2(c, -s, s, c);
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float amp = 0.52;
      mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
      for (int i = 0; i < 4; i++) {
        v += amp * noise(p);
        p = m * p * 2.02 + vec2(2.1, 7.8);
        amp *= 0.49;
      }
      return v;
    }

    vec3 acesFilm(vec3 x) {
      return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / u_res.xy;
      float aspect = u_res.x / max(1.0, u_res.y);

      vec2 p = (uv - vec2(0.5, 0.54)) * vec2(aspect, 1.0);
      vec2 mPos = (u_mouse - vec2(0.5, 0.54)) * vec2(aspect, 1.0);

      float scrollClamped = clamp(u_scroll, 0.0, 1.0);
      float scrollVelClamped = clamp(u_scrollVel, -0.4, 0.4);
      p.y -= scrollClamped * 0.32;
      p.x += sin(scrollClamped * 3.14159) * 0.05;
      p.y += scrollVelClamped * 0.12;

      // Damped gravitational spotlight distortion
      vec2 toMouse = p - mPos;
      float mDist = length(toMouse);
      float mPull = exp(-mDist * mDist * 2.5) * u_mouseActive;
      p -= toMouse * (mPull * 0.075);

      float speedMult = 1.0 + u_exclusive * 0.52 + u_speedTest * 0.78;
      float t = u_time * 0.125 * speedMult;
      float scrollPhase = scrollClamped * 2.05 + scrollVelClamped * 0.5;
      float reactive = clamp(u_energy * 0.72 + u_exclusive * 0.78 + u_speedTest * 0.85 + u_boost * 0.65, 0.0, 1.85);

      // Domain-warped fiber currents
      vec2 pFar = p + vec2(0.0, scrollClamped * 0.12);
      vec2 q = vec2(
        fbm(pFar * 1.48 + vec2(t * 0.82, -t * 0.42)),
        fbm(pFar * 1.48 + vec2(-t * 0.48 + 3.4, t * 0.61 + 1.2))
      );

      vec2 pNear = p - vec2(0.0, scrollClamped * 0.16);
      vec2 r = vec2(
        fbm(pNear * 2.15 + q * 1.65 + vec2(t * 0.55 + scrollClamped * 0.22, 1.9)),
        fbm(pNear * 2.15 + q * 1.55 + vec2(-t * 0.38, -2.3 - scrollClamped * 0.18))
      );

      float f = fbm(p * 1.65 + r * 1.4);

      // Hue-locked Carbon-Obsidian base (#090607 -> #140a0d)
      vec3 obsidianDeep = vec3(0.0353, 0.0235, 0.0275);
      vec3 obsidianRuby = vec3(0.0863, 0.0392, 0.0549);
      vec3 darkCol = mix(obsidianDeep, obsidianRuby, smoothstep(0.0, 1.0, uv.y * 0.78 + f * 0.28 - scrollClamped * 0.07));

      // BandwidthX palette: Crimson-Scarlet, Rose Glow, Molten Amber-Coral, Ruby Wine
      vec3 cCrimson = vec3(0.882, 0.114, 0.282); // #E11D48
      vec3 cScarlet = vec3(0.957, 0.247, 0.369); // #F43F5E
      vec3 cGlow    = vec3(1.000, 0.231, 0.361); // #FF3B5C
      vec3 cAmber   = vec3(0.984, 0.573, 0.235); // #FB923C
      vec3 cWine    = vec3(0.450, 0.070, 0.160);

      // Crown volumetric glow behind hero & console
      vec2 crownP = (uv - vec2(0.5, 0.78 - scrollClamped * 0.15)) * vec2(aspect * 0.62, 1.28);
      float crownMask = exp(-dot(crownP, crownP) * 1.52);

      // Flowing fiber ribbons
      float curtainA = smoothstep(0.35, 0.88, f + q.x * 0.24) * (0.52 + crownMask * 0.92);
      float curtainB = smoothstep(0.40, 0.92, r.x * 0.68 + r.y * 0.45) * (0.40 + crownMask * 0.85);

      // High-velocity optical packet filaments
      vec2 bp = rot2(-0.28 + scrollClamped * 0.12) * (p + vec2(0.0, 0.12));
      float wave1 = sin(bp.x * 3.2 + t * 2.4 + scrollPhase * 0.85 + q.x * 2.2) * 0.15;
      float beam1 = exp(-pow(abs(bp.y - wave1 - 0.10) * 6.2, 1.55));

      float wave2 = cos(bp.x * 2.4 - t * 1.9 - scrollPhase * 0.65 + r.y * 2.3) * 0.19;
      float beam2 = exp(-pow(abs(bp.y - wave2 + 0.13) * 6.8, 1.6));

      float wave3 = sin(bp.x * 4.6 + t * 3.3 + scrollPhase * 1.1 - q.y * 1.9) * 0.095;
      float beam3 = exp(-pow(abs(bp.y - wave3 + 0.01) * 10.5, 1.45));

      // Exclusive Mode focused laser channel along center axis
      float focusAxis = exp(-pow(abs(p.y + 0.04 - sin(p.x * 2.4 + t * 3.8) * 0.04) * 11.0, 1.5));
      float packetPulse = 0.55 + 0.45 * sin(p.x * 9.5 - u_time * 5.2);

      float velEnergy = abs(scrollVelClamped);
      float energyLift = 1.0 + reactive * 0.56 + velEnergy * 0.22;

      vec3 spectrum = mix(cCrimson, cScarlet, smoothstep(0.15, 0.65, uv.x + (q.x - 0.5) * 0.22));
      spectrum = mix(spectrum, cAmber, smoothstep(0.58, 0.98, uv.x + (r.y - 0.5) * 0.24) * (0.46 + u_speedTest * 0.45));

      vec3 glow = vec3(0.0);
      glow += mix(cWine, cCrimson, r.x) * curtainA * 0.115 * energyLift;
      glow += spectrum * curtainB * 0.080 * energyLift;

      glow += mix(cCrimson, cGlow, 0.5) * beam1 * (0.088 + reactive * 0.072) * (0.45 + 0.55 * crownMask);
      glow += mix(cScarlet, cAmber, 0.55) * beam2 * (0.062 + (u_speedTest + u_exclusive) * 0.075) * (0.38 + 0.62 * smoothstep(0.1, 0.9, uv.x));
      glow += mix(cAmber, vec3(1.0, 0.86, 0.82), 0.28) * beam3 * (0.028 + (u_boost + u_speedTest * 0.7 + velEnergy * 0.35) * 0.052);

      // Exclusive lockdown focused crimson-amber conduit
      glow += mix(cGlow, cAmber, 0.35) * focusAxis * packetPulse * u_exclusive * 0.19;

      // Damped cursor volumetric spotlight
      float spot = exp(-mDist * mDist * 4.4) * u_mouseActive;
      vec3 spotColor = mix(cCrimson, cScarlet, smoothstep(0.2, 0.7, u_mouse.x));
      spotColor = mix(spotColor, cAmber, smoothstep(0.65, 1.0, u_mouse.x) * 0.45);
      glow += spotColor * spot * (0.105 + reactive * 0.038);

      // Keep hero typography corridor calm so crisp typography stays high-contrast
      float heroCradle = mix(0.56, 1.0, smoothstep(0.10, 0.72, length((uv - vec2(0.5, 0.64)) * vec2(1.15, 1.55))));
      darkCol += glow * heroCradle;

      float vignette = 1.0 - smoothstep(0.42, 1.36, length((uv - 0.5) * vec2(1.16, 1.05)));
      darkCol *= mix(0.62, 1.0, vignette);
      darkCol = acesFilm(darkCol * 1.03);

      // Alabaster-Rose Light Mode silk canvas (#FBF8F8 with subtle rose/amber aura)
      vec3 lightBase = vec3(0.984, 0.973, 0.973); // #FBF8F8
      vec3 lightWash = vec3(0.961, 0.935, 0.941);
      vec3 lightCol = mix(lightBase, lightWash, smoothstep(0.0, 1.0, (1.0 - uv.y) * 0.65 + f * 0.25));
      float lightRibbon = (beam1 * 0.45 + beam2 * 0.32 + curtainB * 0.38) * (0.55 + reactive * 0.35);
      lightCol = mix(lightCol, vec3(0.972, 0.878, 0.896), clamp(lightRibbon * 0.42, 0.0, 0.45));
      lightCol = mix(lightCol, vec3(0.988, 0.918, 0.862), clamp(beam2 * (0.14 + u_speedTest * 0.16), 0.0, 0.28));
      lightCol = mix(lightCol, vec3(0.965, 0.840, 0.865), clamp(focusAxis * u_exclusive * 0.26, 0.0, 0.32));
      lightCol = mix(lightCol, vec3(0.985, 0.905, 0.918), clamp(spot * 0.24, 0.0, 0.25));

      vec3 col = mix(darkCol, lightCol, smoothstep(0.0, 1.0, u_light));

      // Micro film-grain dithering (~1.6/255) to eliminate dark-gradient banding
      float grain = (hash21(gl_FragCoord.xy + fract(u_time) * 193.7) - 0.5) * (1.6 / 255.0);
      col = clamp(col + grain, 0.0, 1.0);

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compileShader(gl, type, source) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function initWebGL() {
    const gl =
      canvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      }) || canvas.getContext('experimental-webgl');

    if (!gl) return null;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(prog, 'a_pos');
    gl.useProgram(prog);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uniforms = {
      res: gl.getUniformLocation(prog, 'u_res'),
      time: gl.getUniformLocation(prog, 'u_time'),
      mouse: gl.getUniformLocation(prog, 'u_mouse'),
      mouseActive: gl.getUniformLocation(prog, 'u_mouseActive'),
      scroll: gl.getUniformLocation(prog, 'u_scroll'),
      scrollVel: gl.getUniformLocation(prog, 'u_scrollVel'),
      energy: gl.getUniformLocation(prog, 'u_energy'),
      exclusive: gl.getUniformLocation(prog, 'u_exclusive'),
      speedTest: gl.getUniformLocation(prog, 'u_speedTest'),
      boost: gl.getUniformLocation(prog, 'u_boost'),
      light: gl.getUniformLocation(prog, 'u_light'),
    };

    function resizeGL() {
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    function renderGL(now) {
      stepSignals();
      const t = REDUCED_MOTION ? 3.8 : (now - startTime) * 0.001;
      const docScrollRange = Math.max(1, document.documentElement.scrollHeight - height);
      const scrollNorm = Math.max(0, Math.min(1, scrollState.smoothY / docScrollRange));

      gl.useProgram(prog);
      gl.uniform2f(uniforms.res, canvas.width, canvas.height);
      gl.uniform1f(uniforms.time, t);
      gl.uniform2f(uniforms.mouse, pointer.x, pointer.y);
      gl.uniform1f(uniforms.mouseActive, pointer.active);
      gl.uniform1f(uniforms.scroll, scrollNorm);
      gl.uniform1f(uniforms.scrollVel, scrollState.vel);
      gl.uniform1f(uniforms.energy, smoothEnergy);
      gl.uniform1f(uniforms.exclusive, smoothExclusive);
      gl.uniform1f(uniforms.speedTest, smoothSpeedTest);
      gl.uniform1f(uniforms.boost, smoothBoost);
      gl.uniform1f(uniforms.light, smoothLight);

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      clearTimeout(readyFallbackTimer);
      markReady();

      if (!REDUCED_MOTION && !paused) {
        rafId = requestAnimationFrame(renderGL);
      }
    }

    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      paused = true;
      cancelAnimationFrame(rafId);
    });

    canvas.addEventListener('webglcontextrestored', () => {
      paused = document.hidden;
      if (!paused && !REDUCED_MOTION) {
        rafId = requestAnimationFrame(renderGL);
      }
    });

    resizeGL();
    renderGL(performance.now());

    return {
      resize: resizeGL,
      renderOnce: () => renderGL(performance.now()),
      resume: () => {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(renderGL);
      },
    };
  }

  // =========================================================================
  // CANVAS 2D FALLBACK (When WebGL1 is unavailable)
  // =========================================================================
  function initCanvas2DFallback() {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      clearTimeout(readyFallbackTimer);
      markReady();
      return null;
    }

    function resize2D() {
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function drawOrb(cx, cy, radius, r, g, b, alpha, isLight) {
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.35).toFixed(3)})`);
      grad.addColorStop(1, isLight ? 'rgba(251, 248, 248, 0)' : 'rgba(9, 6, 7, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }

    function render2D(now) {
      stepSignals();
      const t = REDUCED_MOTION ? 0 : (now - startTime) * 0.0005;
      const isLight = smoothLight > 0.5;
      const boost = 1 + smoothEnergy * 0.4 + smoothExclusive * 0.55 + smoothSpeedTest * 0.5 + smoothBoost * 0.4;

      const bg = ctx.createLinearGradient(0, 0, 0, height);
      if (isLight) {
        bg.addColorStop(0, '#fbf8f8');
        bg.addColorStop(1, '#f6eeef');
      } else {
        bg.addColorStop(0, '#12080b');
        bg.addColorStop(0.55, '#090607');
        bg.addColorStop(1, '#070405');
      }
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      ctx.globalCompositeOperation = isLight ? 'multiply' : 'screen';
      const maxDim = Math.max(width, height);
      const baseAlpha = isLight ? 0.07 : 0.12;

      drawOrb(
        width * (0.28 + Math.sin(t) * 0.07),
        height * (0.22 + Math.cos(t * 0.8) * 0.05),
        maxDim * 0.54,
        225,
        29,
        72,
        Math.min(0.32, baseAlpha * boost),
        isLight,
      );

      drawOrb(
        width * (0.72 + Math.cos(t * 0.7) * 0.08),
        height * (0.3 + Math.sin(t * 0.9) * 0.06),
        maxDim * 0.46,
        251,
        146,
        60,
        Math.min(0.24, baseAlpha * 0.7 * boost),
        isLight,
      );

      if (pointer.active > 0.02) {
        drawOrb(
          pointer.x * width,
          (1 - pointer.y) * height,
          maxDim * 0.34,
          244,
          63,
          94,
          (isLight ? 0.06 : 0.11) * pointer.active,
          isLight,
        );
      }

      ctx.globalCompositeOperation = 'source-over';
      clearTimeout(readyFallbackTimer);
      markReady();

      if (!REDUCED_MOTION && !paused) {
        rafId = requestAnimationFrame(render2D);
      }
    }

    resize2D();
    render2D(performance.now());

    return {
      resize: resize2D,
      renderOnce: () => render2D(performance.now()),
      resume: () => {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(render2D);
      },
    };
  }

  const renderer = initWebGL() || initCanvas2DFallback();
  if (!renderer) return;

  // Ensure reduced-motion users still get theme re-renders when toggling light/dark
  const origSetTheme = window.__bxShader.setTheme;
  window.__bxShader.setTheme = (theme) => {
    origSetTheme(theme);
    if (REDUCED_MOTION) {
      smoothLight = state.lightMode;
      renderer.renderOnce();
    }
  };

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      renderer.resize();
      if (REDUCED_MOTION) renderer.renderOnce();
    }, 90);
  });

  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
    if (!paused && !REDUCED_MOTION) {
      renderer.resume();
    } else if (paused) {
      cancelAnimationFrame(rafId);
    }
  });
})();
