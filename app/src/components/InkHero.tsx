import { useEffect, useRef } from 'react'

/**
 * NFT tiles melt into a pool of ink and come back with different art, which is what really happens to an NFT here:
 * its token goes into the pool, and a new piece appears when it comes out. The art is generated, not anyone's work.
 */
const FRAGMENT = `
precision highp float;
uniform vec2 size; uniform float time; uniform vec2 mouse; uniform float narrow;
const float CYCLE = 14.0;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float box(vec2 p, float half_, float r) { vec2 q = abs(p) - half_ + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float phase(float i) { return time / CYCLE + i * 0.37; }
// 1 while it is a tile, 0 while it is ink
float solid(float i) { float p = fract(phase(i)); return smoothstep(0.0, 0.2, p) * (1.0 - smoothstep(0.72, 0.96, p)); }
float half_() { return narrow > 0.5 ? 0.15 : 0.1; }
vec2 place(float i, vec2 uv) {
  float aspect = size.x / size.y;
  float x = narrow > 0.5 ? aspect * (0.2 + 0.3 * i) : aspect * (0.63 + 0.135 * i);
  float up = 0.6 + 0.14 * sin(i * 2.4 + 0.6) + 0.012 * sin(time * 0.8 + i * 2.0);
  vec2 q = uv - vec2(x, mix(0.02, up, solid(i)));
  float a = 0.09 * sin(i * 3.1 + time * 0.25);
  return mat2(cos(a), -sin(a), sin(a), cos(a)) * q;
}
float tile(float i, vec2 uv) {
  float s = solid(i), h = half_() * mix(0.6, 1.0, s);
  return box(place(i, uv), h, mix(h, 0.012, smoothstep(0.55, 1.0, s)));
}
float scene(vec2 uv) {
  float d = uv.y - 0.15 - 0.012 * sin(uv.x * 5.0 + time) - 0.007 * sin(uv.x * 11.0 - time * 1.4);
  for (int i = 0; i < 3; i++) d = smin(d, tile(float(i), uv), mix(0.18, 0.02, solid(float(i))));
  float drop = 0.045 * (1.0 - smoothstep(0.2, 0.42, mouse.y)) * step(0.0, mouse.x);
  return drop > 0.0 ? smin(d, length(uv - mouse) - drop, 0.12) : d;
}
void main() {
  vec2 uv = gl_FragCoord.xy / size.y;
  float d = scene(uv), px = 1.2 / size.y;
  float alpha = smoothstep(px, -px, d);
  if (alpha <= 0.0) { gl_FragColor = vec4(0.0); return; }
  vec2 e = vec2(0.004, 0.0);
  vec2 slope = vec2(scene(uv + e.xy) - d, scene(uv + e.yx) - d) / e.x;
  float edge = clamp(1.0 + d / 0.06, 0.0, 1.0);
  vec3 n = normalize(vec3(slope * edge * edge, 0.55));
  float shine = pow(max(dot(n, normalize(vec3(-0.5, 0.75, 0.6))), 0.0), 26.0);
  float rim = pow(max(dot(n, normalize(vec3(0.7, -0.3, 0.45))), 0.0), 9.0);
  vec3 ink = mix(vec3(0.05, 0.11, 0.52), vec3(0.13, 0.28, 0.92), edge * 0.8 + 0.2 * uv.y);
  vec3 color = ink + shine * vec3(0.85, 0.9, 1.0) + rim * vec3(0.16, 0.3, 0.6);
  for (int k = 0; k < 3; k++) {
    float i = float(k), s = solid(i), h = half_();
    vec2 q = place(i, uv);
    if (s < 0.8 || max(abs(q.x), abs(q.y)) > h) continue;
    // A mirrored 10x10 sprite; the seed changes every time the tile comes back.
    float seed = floor(phase(i)) * 7.0 + i * 13.0;
    vec2 cell = floor((q / h * 0.5 + 0.5) * 10.0);
    vec2 half_cell = vec2(min(cell.x, 9.0 - cell.x), cell.y);
    float inside = step(1.0, half_cell.x) * step(1.0, cell.y) * step(cell.y, 8.0);
    float on = step(0.46, hash(half_cell + seed)) * inside;
    float spot = step(0.8, hash(half_cell * 1.7 + seed + 4.0)) * on;
    float tone = hash(vec2(seed, 2.0));
    vec3 back = tone < 0.34 ? vec3(0.95, 0.96, 0.97) : tone < 0.67 ? vec3(0.66, 0.74, 1.0) : vec3(0.11, 0.25, 0.84);
    vec3 front = tone < 0.67 ? vec3(0.05, 0.06, 0.08) : vec3(0.95, 0.96, 0.97);
    vec3 accent = tone < 0.67 ? vec3(0.11, 0.25, 0.84) : vec3(0.05, 0.06, 0.08);
    vec3 art = mix(mix(back, front, on), accent, spot);
    color = mix(color, art + shine * 0.12, smoothstep(0.8, 0.97, s));
  }
  gl_FragColor = vec4(color * alpha, alpha);
}`

const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'

function start(canvas: HTMLCanvasElement): (() => void) | undefined {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false })
  if (!gl) return undefined
  const program = gl.createProgram()!
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(gl.getAttribLocation(program, 'p'))
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0)
  const at = (name: string) => gl.getUniformLocation(program, name)
  const [size, time, mouse, narrow] = ['size', 'time', 'mouse', 'narrow'].map(at)

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const pointer = [-1, -1]
  let frame = 0
  const draw = (ms: number) => {
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.uniform2f(size, canvas.width, canvas.height)
    // A still picture shows two tiles and one melting.
    gl.uniform1f(time, still ? 5.5 : 5.5 + ms / 1000)
    gl.uniform2f(mouse, pointer[0], pointer[1])
    gl.uniform1f(narrow, canvas.width < canvas.height * 1.5 ? 1 : 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  const loop = (ms: number) => {
    draw(ms)
    frame = requestAnimationFrame(loop)
  }
  const resize = new ResizeObserver(() => {
    const scale = Math.min(devicePixelRatio || 1, 1.5)
    canvas.width = Math.round(canvas.clientWidth * scale)
    canvas.height = Math.round(canvas.clientHeight * scale)
    draw(performance.now())
  })
  // Costs nothing while it is off screen.
  const visible = new IntersectionObserver(([entry]) => {
    cancelAnimationFrame(frame)
    if (entry.isIntersecting && !still) frame = requestAnimationFrame(loop)
  })
  const move = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect()
    pointer[0] = (e.clientX - box.left) / box.height
    pointer[1] = 1 - (e.clientY - box.top) / box.height
  }
  resize.observe(canvas)
  visible.observe(canvas)
  if (!still) addEventListener('pointermove', move, { passive: true })
  return () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    visible.disconnect()
    removeEventListener('pointermove', move)
  }
}

/** Decoration only: without WebGL the page simply has no picture. */
export function InkHero() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => start(canvas.current!), [])
  return <canvas ref={canvas} className="ink" aria-hidden />
}
