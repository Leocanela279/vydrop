<script lang="ts">
  // Decorative WebGL background: a staggered dot lattice lit by two drifting
  // wave sources, one on each side, like two devices signalling each other.
  // Their ripples interfere in the middle. While a transfer runs (`active`),
  // the waves speed up and the dots swell a little, then ease back.

  let { active = false }: { active?: boolean } = $props();

  let canvas: HTMLCanvasElement;
  let probe: HTMLSpanElement;

  const VERTEX = 'attribute vec2 corner; void main() { gl_Position = vec4(corner, 0.0, 1.0); }';

  const FRAGMENT = `precision highp float;
uniform vec2 u_size;     // canvas size in device pixels
uniform float u_dpr;
uniform float u_time;    // wave phase, integrated in JS so speed changes never jump
uniform float u_energy;  // 0 idle, 1 transferring (eased)
uniform vec3 u_ink;      // resting dots
uniform vec3 u_accent;   // wave crests

void main() {
  // Staggered rows: a hexagonal lattice with a fixed physical pitch.
  float pitch = 22.0 * u_dpr;
  vec2 cell = vec2(pitch, pitch * 0.866);
  float row = floor(gl_FragCoord.y / cell.y);
  vec2 shift = vec2(mod(row, 2.0) * 0.5 * pitch, 0.0);
  vec2 centre = (floor((gl_FragCoord.xy - shift) / cell) + 0.5) * cell + shift;

  // Two sources drifting on either side.
  float t = u_time;
  vec2 a = u_size * vec2(0.18 + 0.06 * sin(t * 0.11), 0.60 + 0.10 * cos(t * 0.13));
  vec2 b = u_size * vec2(0.82 + 0.06 * cos(t * 0.09), 0.40 + 0.10 * sin(t * 0.15));
  float unit = 1.0 / min(u_size.x, u_size.y);
  float wave = sin(length(centre - a) * unit * 22.0 - t * 1.5)
             + sin(length(centre - b) * unit * 22.0 - t * 1.5 + 2.1);
  wave = wave * 0.25 + 0.5;                  // 0..1
  float crest = smoothstep(0.55, 1.0, wave); // where the ripples meet

  float radius = pitch * mix(0.05, mix(0.15, 0.2, u_energy), wave * wave);
  float d = length(gl_FragCoord.xy - centre);
  float mark = 1.0 - smoothstep(radius - 0.8, radius + 0.8, d); // ~1.5px anti-aliasing

  vec3 colour = mix(u_ink, u_accent, crest);
  float alpha = mark * mix(0.14, mix(0.5, 0.65, u_energy), crest);
  gl_FragColor = vec4(colour * alpha, alpha); // premultiplied
}`;

  /** Resolves any CSS colour (hex, var(), color()) to linear 0..1 RGB via a hidden probe. */
  function readColour(value: string): [number, number, number] {
    probe.style.color = value;
    const css = getComputedStyle(probe).color;
    const parts = (css.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
    const rgb = css.startsWith('color(') ? parts : parts.map((p) => p / 255);
    return [rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0];
  }

  let target = 0;
  $effect(() => {
    target = active ? 1 : 0;
  });

  $effect(() => {
    const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: true });
    if (!gl) return; // no WebGL: the plain background is fine

    const still = matchMedia('(prefers-reduced-motion: reduce)');
    const dark = matchMedia('(prefers-color-scheme: dark)');

    let uniforms: Record<string, WebGLUniformLocation | null> = {};
    let ready = false;
    let frame = 0;
    let last = 0;
    let phase = 8; // a pleasant still frame for reduced motion
    let energy = 0;
    let dpr = 1;

    function setup(): boolean {
      const compile = (type: number, source: string) => {
        const shader = gl!.createShader(type)!;
        gl!.shaderSource(shader, source);
        gl!.compileShader(shader);
        if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
          console.warn('vydrop: background shader failed', gl!.getShaderInfoLog(shader));
          return null;
        }
        return shader;
      };
      const vs = compile(gl!.VERTEX_SHADER, VERTEX);
      const fs = compile(gl!.FRAGMENT_SHADER, FRAGMENT);
      if (!vs || !fs) return false;
      const program = gl!.createProgram()!;
      gl!.attachShader(program, vs);
      gl!.attachShader(program, fs);
      gl!.linkProgram(program);
      if (!gl!.getProgramParameter(program, gl!.LINK_STATUS)) return false;
      gl!.useProgram(program);

      // One oversized triangle covers the screen.
      gl!.bindBuffer(gl!.ARRAY_BUFFER, gl!.createBuffer());
      gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl!.STATIC_DRAW);
      const corner = gl!.getAttribLocation(program, 'corner');
      gl!.enableVertexAttribArray(corner);
      gl!.vertexAttribPointer(corner, 2, gl!.FLOAT, false, 0, 0);

      uniforms = Object.fromEntries(
        ['u_size', 'u_dpr', 'u_time', 'u_energy', 'u_ink', 'u_accent'].map((n) => [n, gl!.getUniformLocation(program, n)]),
      );
      return true;
    }

    // Colours are read once and on theme changes, never per frame:
    // getComputedStyle in the loop would force style work 60 times a second.
    function applyColours() {
      if (!ready) return;
      const styles = getComputedStyle(canvas);
      gl!.uniform3fv(uniforms.u_ink!, readColour(styles.getPropertyValue('--dot-ink') || 'gray'));
      gl!.uniform3fv(uniforms.u_accent!, readColour(styles.getPropertyValue('--accent') || 'blue'));
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      gl!.viewport(0, 0, canvas.width, canvas.height);
      requestDraw();
    }

    function draw(now: number) {
      frame = 0;
      if (!ready) return;
      const moving = !still.matches;
      if (moving) {
        const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
        last = now;
        // Ease towards the target; speed follows energy, so the phase never jumps.
        energy += (target - energy) * (1 - Math.exp(-dt / 0.6));
        phase += dt * (1 + 1.2 * energy);
      }
      gl!.uniform2f(uniforms.u_size!, canvas.width, canvas.height);
      gl!.uniform1f(uniforms.u_dpr!, dpr);
      gl!.uniform1f(uniforms.u_time!, phase);
      gl!.uniform1f(uniforms.u_energy!, moving ? energy : 0);
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);
      if (moving && document.visibilityState === 'visible') frame = requestAnimationFrame(draw);
    }

    function requestDraw() {
      if (!frame) frame = requestAnimationFrame(draw);
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') {
        last = 0; // no catch-up jump after the tab was hidden
        requestDraw();
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    }

    function onThemeChange() {
      applyColours();
      requestDraw();
    }

    function onMotionChange() {
      last = 0;
      requestDraw();
    }

    function onContextLost(event: Event) {
      event.preventDefault();
      ready = false;
      cancelAnimationFrame(frame);
      frame = 0;
    }

    function onContextRestored() {
      ready = setup();
      applyColours();
      resize();
    }

    ready = setup();
    applyColours();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    document.addEventListener('visibilitychange', onVisibility);
    dark.addEventListener('change', onThemeChange);
    still.addEventListener('change', onMotionChange);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      dark.removeEventListener('change', onThemeChange);
      still.removeEventListener('change', onMotionChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
    };
  });
</script>

<canvas class="dots" bind:this={canvas} aria-hidden="true"></canvas>
<span class="probe" bind:this={probe} aria-hidden="true"></span>

<style>
  .dots {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    z-index: 0;
    pointer-events: none;
    /* Calm edges: the field fades out towards the corners. */
    -webkit-mask-image: radial-gradient(ellipse 80% 75% at 50% 42%, #000 30%, transparent 100%);
    mask-image: radial-gradient(ellipse 80% 75% at 50% 42%, #000 30%, transparent 100%);
  }
  .probe {
    display: none;
  }
</style>
