import { useEffect, useRef, useState } from 'react'
import { fmt, HREF } from '../lib/ui'

// O pulmão do paciente 1 em 3D, no topo da página inicial.
//
// As malhas vêm prontas de public/pulmao.bin (scripts/pulmao_malha.ts): a superfície do pulmão, as
// vias aéreas, os vasos e os bolsões de enfisema, todas tiradas do mesmo exame que o app analisa.
// O tecido é desenhado com aparência de pulmão de verdade (rosado, úmido, com o desenho dos lóbulos);
// onde o mouse passa ele fica transparente, como um raio X, e mostra o que há por dentro.

type V3 = [number, number, number]

interface MeshInfo { vertices: number; indices: number; wide: boolean; pos: number; nrm: number; att: number; idx: number }
interface Bulla { id: number; cm3: number; c: V3; r: number; side: string; level: string }
interface Header {
  exam: string
  size: V3
  lungCm3: number
  lowCm3: number
  center: V3
  clusters: Bulla[]
  meshes: Record<'lung' | 'airway' | 'vessel' | 'bulla', MeshInfo>
}
interface LungAsset { h: Header; bin: Uint8Array }

let assetCache: Promise<LungAsset> | null = null
function loadAsset() {
  assetCache ??= fetch('/pulmao.bin').then((r) => {
    if (!r.ok) throw new Error(String(r.status))
    return r.arrayBuffer()
  }).then((buf) => {
    const n = new DataView(buf).getUint32(0, true)
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as Header
    return { h, bin: new Uint8Array(buf, 4 + n) }
  })
  return assetCache
}

// ───────────────────────── shaders ─────────────────────────

const VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
layout(location = 2) in vec2 aAtt;
uniform mat4 uVP;
uniform vec3 uSize, uCenter;
uniform float uBreath, uInflate;
out vec3 vW, vN, vObj;
out float vDen, vTag;
void main() {
  vec3 o = aPos * uSize;
  vec3 p = o - uCenter;
  // respiração: o pulmão cresce para os lados e para baixo (o diafragma desce), o ápice quase não mexe
  float b = uBreath;
  p.xy *= 1.0 + 0.02 * b;
  p.z -= 0.04 * b * (uSize.z - o.z);
  vec3 n = normalize(aNrm);
  p += n * uInflate;
  vW = p; vN = n; vObj = o;
  vDen = aAtt.x; vTag = floor(aAtt.y * 255.0 + 0.5);
  gl_Position = uVP * vec4(p, 1.0);
}`

const FS = `#version 300 es
precision highp float;
in vec3 vW, vN, vObj;
in float vDen, vTag;
uniform int uKind; // 0 pulmão, 1 vias aéreas, 2 vasos, 3 bolsões
uniform vec3 uCam, uL1, uL2;
uniform vec3 uLens; // centro (px do canvas) e raio (px)
uniform float uLensK, uHover, uTime;
out vec4 outColor;

float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
vec3 hash3(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453);
}
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 x) { return 0.5 * vnoise(x) + 0.3 * vnoise(x * 2.1 + 3.1) + 0.2 * vnoise(x * 4.3 + 7.7); }
// células de Voronoi: F2 − F1 é pequeno perto da fronteira entre duas células (os septos dos lóbulos)
vec2 worley(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  float d1 = 9.0, d2 = 9.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int k = -1; k <= 1; k++) {
    vec3 g = vec3(float(k), float(y), float(z));
    vec3 o = hash3(i + g);
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return vec2(d1, d2);
}
float ggx(vec3 n, vec3 L, vec3 V, float rough, float f0) {
  vec3 H = normalize(L + V);
  float nh = max(dot(n, H), 0.0), nl = max(dot(n, L), 0.0), nv = max(dot(n, V), 1e-3);
  float a2 = rough * rough * rough * rough;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159 * d * d);
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
  float F = f0 + (1.0 - f0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  return D * G * F / (4.0 * nv + 1e-3);
}

void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(uCam - vW);
  float nv = max(dot(n, V), 0.0);
  float fres = pow(1.0 - nv, 3.0);
  float ld = distance(gl_FragCoord.xy, uLens.xy);
  float lens = (1.0 - smoothstep(uLens.z * 0.7, uLens.z, ld)) * uLensK;
  float ring = smoothstep(uLens.z * 0.86, uLens.z * 0.97, ld) * (1.0 - smoothstep(uLens.z * 0.97, uLens.z * 1.04, ld)) * uLensK;

  vec3 base; float rough, f0 = 0.035, wrap = 0.4, sss = 0.0, emit = 0.0;
  if (uKind == 0) {
    // pleura sobre o tecido: rosa com manchas, lóbulos poligonais e pontinhos escuros nos septos
    vec2 w = worley(vObj / 16.0);
    float septa = 1.0 - smoothstep(0.02, 0.11, w.y - w.x);
    float blot = fbm(vObj * 0.03);
    float fine = fbm(vObj * 0.45);
    base = mix(vec3(0.78, 0.40, 0.41), vec3(0.95, 0.64, 0.62), blot);
    base *= mix(0.84, 1.06, fine);
    base = mix(base, vec3(0.50, 0.17, 0.22), smoothstep(0.30, 0.55, vDen) * 0.45); // onde a tomografia é mais densa
    base = mix(base, vec3(0.66, 0.50, 0.55), septa * 0.38);
    float speck = smoothstep(0.78, 0.86, vnoise(vObj * 0.55)) * (0.35 + septa);
    base = mix(base, vec3(0.16, 0.13, 0.15), clamp(speck, 0.0, 1.0) * 0.55);
    rough = 0.32 + 0.12 * fine; sss = 1.0;
  } else if (uKind == 1) {
    float rings = 0.5 + 0.5 * sin(vObj.z * 1.6);
    base = mix(vec3(0.86, 0.72, 0.66), vec3(0.95, 0.85, 0.78), rings * 0.6);
    rough = 0.3; sss = 0.6;
  } else if (uKind == 2) {
    base = mix(vec3(0.46, 0.06, 0.09), vec3(0.62, 0.14, 0.16), fbm(vObj * 0.2));
    rough = 0.35; sss = 0.5;
  } else {
    bool hov = abs(vTag - uHover) < 0.5 && uHover > 0.0;
    base = vec3(1.0, 0.48, 0.24);
    rough = 0.25; f0 = 0.06;
    emit = 0.28 + 0.12 * sin(uTime * 2.0 + vTag) + (hov ? 0.55 : 0.0);
    if (hov) base = mix(base, vec3(1.0, 0.85, 0.6), 0.35);
  }

  float d1 = max((dot(n, uL1) + wrap) / (1.0 + wrap), 0.0);
  float d2 = max((dot(n, uL2) + wrap) / (1.0 + wrap), 0.0);
  float amb = 0.16 + 0.10 * n.z;
  vec3 col = base * (amb + 0.95 * d1 * vec3(1.0, 0.97, 0.93) + 0.35 * d2 * vec3(0.75, 0.82, 1.0));
  // luz atravessando o tecido perto do terminador: um tom avermelhado, como em pele e órgãos
  col += sss * vec3(0.55, 0.10, 0.08) * pow(1.0 - abs(dot(n, uL1)), 2.0) * 0.35;
  col += (ggx(n, uL1, V, rough, f0) * vec3(1.0, 0.97, 0.94) + 0.4 * ggx(n, uL2, V, rough, f0)) * 0.9;
  col += fres * vec3(0.45, 0.55, 0.85) * (uKind == 0 ? 0.28 : 0.15);
  col += base * emit;

  float alpha = 1.0;
  if (uKind == 0) {
    // fora da lente: tecido quase opaco; dentro dela: só um vidro fino com a borda acesa
    alpha = mix(0.95, 0.05 + 0.4 * fres, lens);
    col = mix(col, col * 0.7 + vec3(0.3, 0.45, 0.8) * fres, lens * 0.6);
    col += ring * vec3(1.0, 0.62, 0.42) * 0.45;
    alpha = max(alpha, ring * 0.5);
  }
  col = col / (1.0 + col * 0.35); // tom suave nos brilhos
  outColor = vec4(pow(col, vec3(0.92)) * alpha, alpha);
}`

// ───────────────────────── matemática da câmera ─────────────────────────

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
const mix3 = (a: V3, b: V3, c: V3, x: number, y: number, z: number): V3 => [a[0] * x + b[0] * y + c[0] * z, a[1] * x + b[1] * y + c[1] * z, a[2] * x + b[2] * y + c[2] * z]

function viewProj(eye: V3, fov: number, aspect: number) {
  const f = norm(sub([0, 0, 0], eye))
  const r = norm(cross(f, [0, 0, 1]))
  const u = cross(r, f)
  const near = 20, far = 3000
  const t = 1 / Math.tan(fov / 2)
  const P = [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]
  const Vm = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]
  const out = new Float32Array(16)
  for (let c = 0; c < 4; c++) for (let rI = 0; rI < 4; rI++) {
    let s = 0
    for (let k = 0; k < 4; k++) s += P[k * 4 + rI] * Vm[c * 4 + k]
    out[c * 4 + rI] = s
  }
  return { vp: out, f, r, u }
}

// ───────────────────────── componente ─────────────────────────

const FOV = (34 * Math.PI) / 180
const ORDER = ['vessel', 'airway', 'bulla'] as const
const KIND = { lung: 0, airway: 1, vessel: 2, bulla: 3 }
const LADO: Record<string, string> = { direito: 'direito', esquerdo: 'esquerdo' }

export default function HeroLung3D() {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [info, setInfo] = useState<{ n: number; laa: number } | null>(null)
  const [tip, setTip] = useState<Bulla | null>(null)

  useEffect(() => {
    const cv = canvasRef.current!, wrap = wrapRef.current!
    const gl = cv.getContext('webgl2', { antialias: true, premultipliedAlpha: true, alpha: true })
    if (!gl) { setState('error'); return }
    let alive = true, raf = 0
    let visible = true
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const S = {
      az: -Math.PI / 2 - 0.42, el: 0.12, vaz: 0, vel: 0,
      dist: 600,
      drag: null as { x: number; y: number; moved: number } | null,
      mouse: null as { x: number; y: number } | null, // px CSS dentro do canvas
      lens: [0, 0] as [number, number], lensK: 0,
      hover: 0, lastInput: -1e9,
      eye: [0, -600, 0] as V3, basis: { f: [0, 1, 0] as V3, r: [1, 0, 0] as V3, u: [0, 0, 1] as V3 },
    }

    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src); gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    let prog: WebGLProgram
    try {
      prog = gl.createProgram()!
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS))
      gl.linkProgram(prog)
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link')
    } catch (e) {
      console.error(e); setState('error'); return
    }
    const U = (n: string) => gl.getUniformLocation(prog, n)
    const L = Object.fromEntries(['uVP', 'uSize', 'uCenter', 'uBreath', 'uInflate', 'uKind', 'uCam', 'uL1', 'uL2', 'uLens', 'uLensK', 'uHover', 'uTime'].map((n) => [n, U(n)]))

    let asset: LungAsset | null = null
    const vaos: Record<string, { vao: WebGLVertexArrayObject; count: number; type: number }> = {}
    const buffers: WebGLBuffer[] = []

    loadAsset().then((a) => {
      if (!alive) return
      asset = a
      const { h, bin } = a
      for (const [name, m] of Object.entries(h.meshes)) {
        const vao = gl.createVertexArray()!
        gl.bindVertexArray(vao)
        const buf = (target: number, off: number, bytes: number) => {
          const b = gl.createBuffer()!; buffers.push(b)
          gl.bindBuffer(target, b); gl.bufferData(target, bin.subarray(off, off + bytes), gl.STATIC_DRAW)
        }
        buf(gl.ARRAY_BUFFER, m.pos, m.vertices * 6)
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 6, 0)
        buf(gl.ARRAY_BUFFER, m.nrm, m.vertices * 4)
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.BYTE, true, 4, 0)
        buf(gl.ARRAY_BUFFER, m.att, m.vertices * 2)
        gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.UNSIGNED_BYTE, true, 2, 0)
        buf(gl.ELEMENT_ARRAY_BUFFER, m.idx, m.indices * (m.wide ? 4 : 2))
        gl.bindVertexArray(null)
        vaos[name] = { vao, count: m.indices, type: m.wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT }
      }
      setInfo({ n: h.clusters.length, laa: (100 * h.lowCm3) / h.lungCm3 })
      setState('ready')
    }).catch(() => alive && setState('error'))

    // ── tamanho ──
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.max(1, Math.round(wrap.clientWidth * dpr)), hh = Math.max(1, Math.round(wrap.clientHeight * dpr))
      if (cv.width !== w || cv.height !== hh) { cv.width = w; cv.height = hh }
    }
    const ro = new ResizeObserver(fit); ro.observe(wrap); fit()
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting }); io.observe(wrap)

    // ── bolsão sob o mouse: o raio da câmera contra a esfera de mesmo volume de cada bolsão ──
    const pick = (mx: number, my: number) => {
      if (!asset) return 0
      const W = wrap.clientWidth, H = wrap.clientHeight
      const x = (mx / W) * 2 - 1, y = 1 - (my / H) * 2
      const ty = Math.tan(FOV / 2), tx = ty * (W / H)
      const { f, r, u } = S.basis
      const d = norm(mix3(f, r, u, 1, x * tx, y * ty))
      let best = 0, bt = Infinity
      for (const c of asset.h.clusters) {
        const p = sub(c.c, asset.h.center)
        const oc = sub(S.eye, p)
        const b = dot(oc, d), rr = Math.max(c.r * 1.25, 3.5)
        const disc = b * b - (dot(oc, oc) - rr * rr)
        if (disc < 0) continue
        const t = -b - Math.sqrt(disc)
        if (t > 0 && t < bt) { bt = t; best = c.id }
      }
      return best
    }

    const down = (e: PointerEvent) => {
      S.drag = { x: e.clientX, y: e.clientY, moved: 0 }
      if (e.pointerType === 'touch') { const rect = cv.getBoundingClientRect(); S.mouse = { x: e.clientX - rect.left, y: e.clientY - rect.top } } // no toque, a lente vai onde o dedo encosta
      cv.setPointerCapture(e.pointerId)
      S.lastInput = performance.now()
    }
    const move = (e: PointerEvent) => {
      const rect = cv.getBoundingClientRect()
      S.mouse = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      S.lastInput = performance.now()
      if (S.drag) {
        const dx = e.clientX - S.drag.x, dy = e.clientY - S.drag.y
        S.drag.x = e.clientX; S.drag.y = e.clientY
        S.drag.moved += Math.abs(dx) + Math.abs(dy)
        S.vaz = -dx * 0.0065; S.vel = dy * 0.0065
        S.az += S.vaz; S.el = Math.max(-1.2, Math.min(1.2, S.el + S.vel))
      }
    }
    const up = () => {
      if (S.drag && S.drag.moved < 5 && S.hover) location.hash = HREF.pulmao
      S.drag = null
    }
    const leave = () => { if (!S.drag) S.mouse = null }
    cv.addEventListener('pointerdown', down)
    cv.addEventListener('pointermove', move)
    cv.addEventListener('pointerup', up)
    cv.addEventListener('pointercancel', up)
    cv.addEventListener('pointerleave', leave)

    const t0 = performance.now()
    let last = t0, lastTip = 0, shown = 0
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (!asset || !visible || document.hidden) return
      const t = (now - t0) / 1000
      const W = wrap.clientWidth, H = wrap.clientHeight

      // giro: inércia depois de arrastar; parado, vira devagar sozinho
      if (!S.drag) {
        S.az += S.vaz; S.el = Math.max(-1.2, Math.min(1.2, S.el + S.vel))
        S.vaz *= 0.94; S.vel *= 0.94
        if (!reduce && now - S.lastInput > 2500) S.az += dt * 0.16
        S.el += (0.12 - S.el) * Math.min(1, dt * 0.4) * (now - S.lastInput > 2500 ? 1 : 0)
      }

      // lente de raio X: segue o mouse; sem mouse, passeia sozinha sobre o pulmão
      let target: [number, number]
      if (S.mouse) target = [S.mouse.x, S.mouse.y]
      else target = [W * (0.5 + 0.2 * Math.sin(t * 0.37)), H * (0.48 + 0.2 * Math.sin(t * 0.53 + 1.3))]
      const k = Math.min(1, dt * (S.mouse ? 18 : 3))
      S.lens[0] += (target[0] - S.lens[0]) * k; S.lens[1] += (target[1] - S.lens[1]) * k
      const lensOn = S.mouse ? 1 : reduce ? 0 : 0.85
      S.lensK += (lensOn - S.lensK) * Math.min(1, dt * 4)

      const h = asset.h
      // distância que faz o pulmão caber inteiro de qualquer ângulo: a largura máxima é a diagonal da base
      const tanY = Math.tan(FOV / 2), tanX = tanY * (W / H)
      S.dist = Math.max((0.5 * Math.hypot(h.size[0], h.size[1])) / tanX, (0.5 * h.size[2]) / tanY) * 0.9
      S.eye = [S.dist * Math.cos(S.el) * Math.cos(S.az), S.dist * Math.cos(S.el) * Math.sin(S.az), S.dist * Math.sin(S.el)]
      const { vp, f, r, u } = viewProj(S.eye, FOV, W / H)
      S.basis = { f, r, u }

      // passa o mouse num bolsão: destaca e mostra o volume dele
      if (S.mouse && !S.drag && now - lastTip > 60) {
        lastTip = now
        const id = pick(S.mouse.x, S.mouse.y)
        S.hover = id
        if (id !== shown) { shown = id; setTip(h.clusters.find((c) => c.id === id) ?? null) }
        cv.style.cursor = id ? 'pointer' : 'grab'
      } else if (!S.mouse && shown) { shown = 0; S.hover = 0; setTip(null) }
      if (S.drag) cv.style.cursor = 'grabbing'
      if (tipRef.current && S.mouse) tipRef.current.style.transform = `translate(${S.mouse.x + 16}px, ${S.mouse.y + 14}px)`

      const dpr = cv.width / Math.max(1, W)
      gl.viewport(0, 0, cv.width, cv.height)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.useProgram(prog)
      gl.uniformMatrix4fv(L.uVP, false, vp)
      gl.uniform3fv(L.uSize, h.size)
      gl.uniform3fv(L.uCenter, h.center)
      gl.uniform1f(L.uBreath, reduce ? 0 : 0.5 - 0.5 * Math.cos((t * 2 * Math.PI) / 5))
      gl.uniform3fv(L.uCam, S.eye)
      // luz principal do alto à esquerda da câmera, luz de preenchimento fria do outro lado
      gl.uniform3fv(L.uL1, norm(mix3(r, u, f, -0.55, 0.75, -0.45)))
      gl.uniform3fv(L.uL2, norm(mix3(r, u, f, 0.8, -0.2, -0.3)))
      gl.uniform3f(L.uLens, S.lens[0] * dpr, (H - S.lens[1]) * dpr, Math.min(W, H) * 0.2 * dpr)
      gl.uniform1f(L.uLensK, S.lensK)
      gl.uniform1f(L.uHover, S.hover)
      gl.uniform1f(L.uTime, t)

      // por dentro, opacos: vasos, vias aéreas e bolsões
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND)
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK)
      for (const name of ORDER) {
        const m = vaos[name]
        gl.uniform1i(L.uKind, KIND[name])
        gl.uniform1f(L.uInflate, 0)
        gl.bindVertexArray(m.vao)
        gl.drawElements(gl.TRIANGLES, m.count, m.type, 0)
      }
      // a superfície do pulmão por cima, translúcida: primeiro a parede de trás, depois a da frente
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false)
      const lung = vaos.lung
      gl.uniform1i(L.uKind, 0)
      gl.uniform1f(L.uInflate, 0.6)
      gl.bindVertexArray(lung.vao)
      gl.cullFace(gl.FRONT); gl.drawElements(gl.TRIANGLES, lung.count, lung.type, 0)
      gl.cullFace(gl.BACK); gl.drawElements(gl.TRIANGLES, lung.count, lung.type, 0)
      gl.depthMask(true)
      gl.bindVertexArray(null)
    }
    raf = requestAnimationFrame(frame)

    return () => {
      alive = false
      cancelAnimationFrame(raf)
      ro.disconnect(); io.disconnect()
      cv.removeEventListener('pointerdown', down)
      cv.removeEventListener('pointermove', move)
      cv.removeEventListener('pointerup', up)
      cv.removeEventListener('pointercancel', up)
      cv.removeEventListener('pointerleave', leave)
      for (const v of Object.values(vaos)) gl.deleteVertexArray(v.vao)
      for (const b of buffers) gl.deleteBuffer(b)
      gl.deleteProgram(prog)
    }
  }, [])

  return (
    <div className="hero-3d" ref={wrapRef}>
      <canvas ref={canvasRef} aria-label="Pulmão do paciente 1 em 3D: arraste para girar, passe o mouse para ver por dentro" />
      {state !== 'ready' && <div className="hero-3d-msg">{state === 'loading' ? 'Montando o pulmão…' : 'Não deu para desenhar o pulmão em 3D neste navegador.'}</div>}
      <div className={`hero-3d-tip${tip ? ' on' : ''}`} ref={tipRef}>
        {tip && (
          <>
            <b>Bolsão de enfisema</b>
            <span>{fmt(tip.cm3, tip.cm3 < 1 ? 2 : 1)} cm³ · pulmão {LADO[tip.side] ?? tip.side}, terço {tip.level}</span>
            <em>clique para visitar em 3D</em>
          </>
        )}
      </div>
      {info && (
        <div className="hero-3d-legend">
          <span><i className="sw bulla" />{info.n} bolsões de enfisema</span>
          <span><i className="sw vessel" />vasos</span>
          <span><i className="sw airway" />brônquios</span>
        </div>
      )}
    </div>
  )
}
