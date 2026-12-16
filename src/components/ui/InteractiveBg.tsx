import React, { useEffect, useRef } from 'react';

interface InteractiveBgProps {
  /** Normalized throughput energy 0..1 */
  energy?: number;
  /** Tightens the atmospheric field into a focused crimson lock aura */
  exclusiveActive?: boolean;
  /** Resolved UI theme */
  theme: 'dark' | 'light';
}

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_res;
uniform float u_time;
uniform float u_energy;
uniform float u_exclusive;
uniform float u_light;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  float t = u_time * (0.22 + u_energy * 0.28);

  // Sculpted packet-horizon current ribbons
  float wave1 = sin(p.x * 2.2 - t * 1.15 + noise(p * 1.8 + t * 0.2) * 1.6) * 0.14;
  float band1 = exp(-abs(p.y - wave1 + 0.14) * (4.6 + u_exclusive * 1.8));

  float wave2 = cos(p.x * 1.6 + t * 0.85 - noise(p * 2.1 - t * 0.18) * 1.4) * 0.17;
  float band2 = exp(-abs(p.y - wave2 - 0.18) * 5.2);

  // Radial network telemetry core glow (shifts tightly toward top-center in Exclusive Mode)
  vec2 coreCenter = mix(vec2(-0.28 * aspect, 0.26), vec2(0.0, 0.14), u_exclusive);
  float distCore = length(p - coreCenter);
  float coreRadius = mix(1.35, 1.85, u_exclusive);
  float coreGlow = exp(-distCore * coreRadius) * (0.34 + u_energy * 0.24 + u_exclusive * 0.28);

  // Secondary warm amber-coral upload shimmer at lower right
  vec2 amberCenter = vec2(0.36 * aspect, -0.30);
  float amberGlow = exp(-length(p - amberCenter) * 1.65) * (0.14 + u_energy * 0.12) * (1.0 - u_exclusive * 0.55);

  // Subtle concentric telemetry pulse ring in Exclusive Mode
  float pulseRing = smoothstep(0.03, 0.0, abs(distCore - fract(u_time * 0.18) * 1.25)) * u_exclusive * 0.14;

  // Fine film grain to avoid banding
  float grain = (hash(gl_FragCoord.xy + fract(u_time) * 60.0) - 0.5) * 0.014;

  if (u_light > 0.5) {
    // Alabaster-Rose light canvas
    vec3 base = vec3(0.980, 0.968, 0.968);
    vec3 roseWash = vec3(0.955, 0.865, 0.882);
    vec3 crimsonTint = vec3(0.84, 0.18, 0.28);
    vec3 amberTint = vec3(0.95, 0.62, 0.34);

    vec3 col = base;
    col = mix(col, roseWash, clamp(band1 * 0.36 + band2 * 0.22, 0.0, 0.55));
    col = mix(col, crimsonTint, clamp(coreGlow * 0.18 + pulseRing * 0.45, 0.0, 0.26));
    col = mix(col, amberTint, clamp(amberGlow * 0.18, 0.0, 0.14));
    col += grain * 0.4;
    gl_FragColor = vec4(col, 1.0);
  } else {
    // Hue-locked Carbon-Obsidian dark canvas (#090607)
    vec3 base = vec3(0.035, 0.023, 0.027);
    vec3 deepRuby = vec3(0.24, 0.035, 0.075);
    vec3 crimson = vec3(0.88, 0.11, 0.28);
    vec3 amber = vec3(0.98, 0.57, 0.23);

    vec3 col = base;
    col += deepRuby * (band1 * 0.44 + band2 * 0.26);
    col += crimson * (coreGlow * 0.42 + band1 * u_energy * 0.12 + pulseRing);
    col += amber * (amberGlow * 0.32 + band2 * u_energy * 0.07);

    // Gentle edge vignette
    float vig = smoothstep(1.38, 0.25, length(p));
    col *= mix(0.68, 1.0, vig);
    col += grain;
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
}
`;

export const InteractiveBg: React.FC<InteractiveBgProps> = ({
  energy = 0.18,
  exclusiveActive = false,
  theme,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    targetEnergy: energy,
    currentEnergy: energy,
    targetExclusive: exclusiveActive ? 1 : 0,
    currentExclusive: exclusiveActive ? 1 : 0,
    theme,
  });

  useEffect(() => {
    stateRef.current.targetEnergy = Math.max(0, Math.min(1, energy));
    stateRef.current.targetExclusive = exclusiveActive ? 1 : 0;
    stateRef.current.theme = theme;
  }, [energy, exclusiveActive, theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let disposed = false;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.floor(window.innerWidth * dpr * 0.65));
      const h = Math.max(1, Math.floor(window.innerHeight * dpr * 0.65));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      if (gl) {
        gl.viewport(0, 0, w, h);
      }
    };

    resize();
    window.addEventListener('resize', resize);

    if (gl) {
      const compile = (type: number, src: string) => {
        const shader = gl.createShader(type);
        if (!shader) return null;
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          gl.deleteShader(shader);
          return null;
        }
        return shader;
      };

      const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      const prog = gl.createProgram();

      if (vs && fs && prog) {
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);

        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          gl.useProgram(prog);
          const buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
            gl.STATIC_DRAW
          );
          const posLoc = gl.getAttribLocation(prog, 'a_pos');
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

          const uRes = gl.getUniformLocation(prog, 'u_res');
          const uTime = gl.getUniformLocation(prog, 'u_time');
          const uEnergy = gl.getUniformLocation(prog, 'u_energy');
          const uExclusive = gl.getUniformLocation(prog, 'u_exclusive');
          const uLight = gl.getUniformLocation(prog, 'u_light');

          const start = performance.now();

          const renderWebGL = (now: number) => {
            if (disposed) return;
            if (!document.hidden) {
              const s = stateRef.current;
              s.currentEnergy += (s.targetEnergy - s.currentEnergy) * 0.05;
              s.currentExclusive += (s.targetExclusive - s.currentExclusive) * 0.06;

              gl.uniform2f(uRes, canvas.width, canvas.height);
              gl.uniform1f(uTime, (now - start) * 0.001);
              gl.uniform1f(uEnergy, s.currentEnergy);
              gl.uniform1f(uExclusive, s.currentExclusive);
              gl.uniform1f(uLight, s.theme === 'light' ? 1.0 : 0.0);
              gl.drawArrays(gl.TRIANGLES, 0, 6);
            }
            if (!prefersReducedMotion) {
              rafId = requestAnimationFrame(renderWebGL);
            }
          };

          renderWebGL(performance.now());

          return () => {
            disposed = true;
            cancelAnimationFrame(rafId);
            window.removeEventListener('resize', resize);
            gl.deleteProgram(prog);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
          };
        }
      }
    }

    // Canvas2D graceful fallback
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const render2D = (now: number) => {
        if (disposed) return;
        if (!document.hidden) {
          const w = canvas.width;
          const h = canvas.height;
          const s = stateRef.current;
          s.currentEnergy += (s.targetEnergy - s.currentEnergy) * 0.06;
          s.currentExclusive += (s.targetExclusive - s.currentExclusive) * 0.06;

          ctx.fillStyle = s.theme === 'light' ? '#FAF7F7' : '#090607';
          ctx.fillRect(0, 0, w, h);

          const pulse = Math.sin(now * 0.0007) * 0.05;
          const cx = w * (0.28 + s.currentExclusive * 0.22);
          const cy = h * 0.26;
          const rad = Math.max(w, h) * (0.52 + s.currentEnergy * 0.14 + pulse);
          const g1 = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
          if (s.theme === 'light') {
            g1.addColorStop(0, `rgba(200, 30, 53, ${0.09 + s.currentExclusive * 0.06})`);
            g1.addColorStop(1, 'rgba(250, 247, 247, 0)');
          } else {
            g1.addColorStop(0, `rgba(225, 29, 72, ${0.22 + s.currentEnergy * 0.12 + s.currentExclusive * 0.14})`);
            g1.addColorStop(0.55, 'rgba(72, 10, 24, 0.08)');
            g1.addColorStop(1, 'rgba(9, 6, 7, 0)');
          }
          ctx.fillStyle = g1;
          ctx.fillRect(0, 0, w, h);

          const g2 = ctx.createRadialGradient(w * 0.82, h * 0.82, 0, w * 0.82, h * 0.82, Math.max(w, h) * 0.45);
          if (s.theme === 'light') {
            g2.addColorStop(0, 'rgba(217, 119, 6, 0.06)');
            g2.addColorStop(1, 'rgba(250, 247, 247, 0)');
          } else {
            g2.addColorStop(0, `rgba(251, 146, 60, ${0.09 + s.currentEnergy * 0.05})`);
            g2.addColorStop(1, 'rgba(9, 6, 7, 0)');
          }
          ctx.fillStyle = g2;
          ctx.fillRect(0, 0, w, h);
        }
        if (!prefersReducedMotion) {
          rafId = requestAnimationFrame(render2D);
        }
      };
      render2D(performance.now());
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0 overflow-hidden"
    >
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
      />
      {/* Faint architectural guide rails & precision telemetry grid */}
      <svg
        className="absolute inset-0 w-full h-full opacity-[0.38] dark:opacity-[0.42]"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <pattern
            id="bx-grid-rails"
            width="96"
            height="96"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 96 0 L 0 0 0 96"
              fill="none"
              stroke={theme === 'light' ? 'rgba(42,18,24,0.045)' : 'rgba(255,228,232,0.032)'}
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#bx-grid-rails)" />
        {/* Subtle horizontal horizon rail */}
        <line
          x1="0"
          y1="72"
          x2="100%"
          y2="72"
          stroke={theme === 'light' ? 'rgba(200,30,53,0.08)' : 'rgba(244,63,94,0.08)'}
          strokeWidth="1"
        />
      </svg>
    </div>
  );
};
