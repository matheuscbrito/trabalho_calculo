// Renderização do pulmão por ray marching (WebGL2).
//
// Para cada pixel sai um raio r(t) = o + t·d da câmera. Andamos por ele em passos pequenos lendo
// a textura 3D. Quando um campo cruza o seu nível (por exemplo f = −950 nos bolsões), achamos o
// ponto exato por bisseção e iluminamos a superfície usando a normal n = −∇F / ‖∇F‖: o mesmo
// gradiente da etapa 1, agora em três variáveis.

import type { V3, Volume3D } from './volume3d'

export interface Camera {
  pos: V3
  fwd: V3 // direção para onde olha (unitária)
  fovY: number // radianos
}

export interface DrawOptions {
  sel: number // bolsão selecionado (0 = nenhum)
  hover: number
  time: number // s
  near: number // mm
  step: number // mm por passo
  cutZ: number // corte horizontal (mm); ≥ altura da caixa = sem corte
  vesselT: number // limiar dos vasos no canal de densidade (0..1)
  showVessels: boolean
  showAirways: boolean
  showEmph: boolean
}

const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p * 2.0 - 1.0;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
precision highp usampler3D;
uniform sampler3D uVol;
uniform usampler3D uId;
uniform sampler3D uDen;
uniform vec3 uSize, uVox;
uniform vec3 uCam, uF, uR, uU;
uniform vec2 uTan;
uniform float uSel, uHover, uTime, uNear, uStep, uCutZ, uVesT;
uniform float uShowVes, uShowAir, uShowEmph;
in vec2 vUv;
out vec4 outColor;

const float ET = 0.32; // nível dos bolsões (campo B suavizado)
const float AT = 0.5;  // nível das vias aéreas
const float RT = 0.5;  // nível da película do pulmão
const vec3 FOG = vec3(0.030, 0.042, 0.062);

vec4 S(vec3 p) { return texture(uVol, p / uSize); }
float fVes(vec4 s) { return s.a; }
float fld(vec3 p, int k) {
  vec4 s = S(p);
  return k == 0 ? s.b : k == 1 ? fVes(s) : k == 2 ? s.g : s.r;
}
// gradiente por diferenças centrais: ∂F/∂x ≈ (F(x+h) − F(x−h)) / 2h, idem em y e z
vec3 grad(vec3 p, int k) {
  vec3 h = uVox * 0.8;
  return vec3(
    fld(p + vec3(h.x, 0, 0), k) - fld(p - vec3(h.x, 0, 0), k),
    fld(p + vec3(0, h.y, 0), k) - fld(p - vec3(0, h.y, 0), k),
    fld(p + vec3(0, 0, h.z), k) - fld(p - vec3(0, 0, h.z), k)) / (2.0 * h);
}
bool box(vec3 ro, vec3 rd, vec3 bmax, out float t0, out float t1) {
  vec3 inv = 1.0 / rd;
  vec3 a = (vec3(0.0) - ro) * inv, b = (bmax - ro) * inv;
  vec3 lo = min(a, b), hi = max(a, b);
  t0 = max(max(lo.x, lo.y), lo.z);
  t1 = min(min(hi.x, hi.y), hi.z);
  return t1 > max(t0, 0.0);
}
uint idAt(vec3 p) {
  ivec3 n = textureSize(uId, 0);
  ivec3 q = clamp(ivec3(floor(p / uVox)), ivec3(0), n - 1);
  return texelFetch(uId, q, 0).r;
}
vec3 background(vec3 rd) {
  float k = 0.5 + 0.5 * rd.z;
  return mix(vec3(0.020, 0.024, 0.032), vec3(0.045, 0.062, 0.090), k * k);
}

void main() {
  vec3 rd = normalize(uF + vUv.x * uTan.x * uR + vUv.y * uTan.y * uU);
  rd += vec3(1e-6);
  vec3 ro = uCam;
  vec3 col = vec3(0.0);
  float a = 0.0;
  vec3 bg = background(rd);
  vec3 bmax = vec3(uSize.xy, min(uSize.z, uCutZ));
  float t0, t1;
  if (!box(ro, rd, bmax, t0, t1)) { outColor = vec4(bg, 1.0); return; }

  float t = max(t0, uNear);
  // Corte horizontal: no plano z = corte aparece a fatia da tomografia
  if (uCutZ < uSize.z && t0 > uNear && abs(ro.z + rd.z * t0 - bmax.z) < 0.05) {
    vec3 pc = ro + rd * t0 - vec3(0.0, 0.0, 0.5 * uVox.z);
    vec4 s = S(pc);
    vec3 c = vec3(pow(texture(uDen, pc / uSize).r, 1.4) * 0.95 + 0.02);
    float al = 0.92;
    if (s.r > 0.5) { c = mix(c, vec3(0.22, 0.48, 0.88), 0.35); al = 0.5; }
    if (s.a > 0.4 && uShowVes > 0.5) { c = mix(c, vec3(0.80, 0.33, 0.39), 0.6); al = 0.9; }
    if (s.b > ET && uShowEmph > 0.5) { c = vec3(1.0, 0.48, 0.24); al = 0.95; }
    col += (1.0 - a) * c * al; a += (1.0 - a) * al;
  }

  vec4 s = S(ro + rd * t);
  float pE = s.b, pV = fVes(s), pA = s.g, pR = s.r;
  bool inVessel = pV > uVesT; // câmera dentro de um vaso: atravessa sem desenhar a parede por dentro
  int hit = -1;
  float st = uStep;
  for (int i = 0; i < 1500; i++) {
    st = (max(pR, pA) < 0.04 && pE < 0.04) ? uStep * 3.0 : uStep;
    t += st;
    if (t > t1 || a > 0.97) break;
    vec3 p = ro + rd * t;
    s = S(p);
    float e = s.b, v = fVes(s), ai = s.g, r = s.r;

    // película do pulmão: translúcida, mais forte de lado (efeito Fresnel)
    if ((r - RT) * (pR - RT) < 0.0) {
      vec3 n = normalize(grad(p, 3) + 1e-6);
      float fr = pow(1.0 - abs(dot(n, rd)), 2.0);
      float al = 0.045 + 0.30 * fr;
      vec3 c = mix(vec3(0.18, 0.42, 0.85), vec3(0.55, 0.80, 1.0), fr);
      c = mix(c, FOG, 1.0 - exp(-t / 900.0));
      col += (1.0 - a) * c * al; a += (1.0 - a) * al;
    }
    // névoa leve dentro do pulmão, para dar profundidade quando se voa por dentro
    if (r > 0.5) {
      float al = 0.0016 * st;
      col += (1.0 - a) * vec3(0.20, 0.36, 0.62) * al; a += (1.0 - a) * al;
    }

    if (uShowEmph > 0.5 && (e - ET) * (pE - ET) < 0.0) hit = 0;
    else if (uShowVes > 0.5 && !inVessel && v > uVesT && pV <= uVesT) hit = 1;
    else if (uShowAir > 0.5 && (ai - AT) * (pA - AT) < 0.0) hit = 2;
    if (inVessel && v <= uVesT) inVessel = false;
    pE = e; pV = v; pA = ai; pR = r;
    if (hit >= 0) break;
  }

  vec3 outc = col + (1.0 - a) * bg;
  if (hit >= 0) {
    // bisseção no último passo: acha t com F(o + t·d) = nível
    float T = hit == 0 ? ET : hit == 1 ? uVesT : AT;
    float ta = t - st, tb = t;
    float fa = fld(ro + rd * ta, hit) - T;
    for (int j = 0; j < 6; j++) {
      float tm = 0.5 * (ta + tb);
      float fm = fld(ro + rd * tm, hit) - T;
      if ((fm < 0.0) == (fa < 0.0)) { ta = tm; fa = fm; } else tb = tm;
    }
    float th = 0.5 * (ta + tb);
    vec3 p = ro + rd * th;
    vec3 n = -normalize(grad(p, hit) + 1e-6); // o campo cai para fora: −∇F aponta para fora
    if (dot(n, rd) > 0.0) n = -n;
    vec3 L = normalize(-rd + 0.35 * uU + 0.2 * uR);
    float dif = max(dot(n, L), 0.0);
    float spe = pow(max(dot(reflect(-L, n), -rd), 0.0), 28.0);
    float rim = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
    vec3 c;
    if (hit == 0) {
      uint id = idAt(p - n * uVox.x * 1.2);
      if (id == 0u) id = idAt(p - n * uVox.x * 2.6);
      float fid = float(id);
      bool sel = uSel > 0.5 && abs(fid - uSel) < 0.5;
      bool hov = uHover > 0.5 && abs(fid - uHover) < 0.5;
      vec3 base = vec3(1.0, 0.48, 0.24);
      if (uSel > 0.5 && !sel && !hov) base = mix(base, vec3(0.62, 0.42, 0.34), 0.45);
      float glow = sel ? 0.5 + 0.3 * sin(uTime * 4.0) : hov ? 0.55 : 0.2;
      c = base * (0.3 + 0.7 * dif) + glow * base + spe * 0.45 + rim * vec3(1.0, 0.78, 0.5) * 0.55;
    } else if (hit == 1) {
      vec3 base = vec3(0.80, 0.33, 0.39);
      c = base * (0.16 + 0.84 * dif) + spe * 0.35 + rim * vec3(0.9, 0.5, 0.55) * 0.22;
    } else {
      vec3 base = vec3(0.90, 0.87, 0.80);
      c = base * (0.2 + 0.8 * dif) + spe * 0.3 + rim * 0.2;
    }
    c = mix(c, FOG, (1.0 - exp(-th / 700.0)) * 0.85);
    outc = col + (1.0 - a) * c;
  }
  outColor = vec4(outc, 1.0);
}`

const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** Base da câmera: direita e cima a partir da direção do olhar, com z (cabeça) para cima. */
export function cameraBasis(fwd: V3) {
  let r = cross(fwd, [0, 0, 1])
  if (Math.hypot(...r) < 1e-3) r = cross(fwd, [0, 1, 0])
  r = norm(r)
  const u = cross(r, fwd)
  return { r, u }
}

/** Ponto 3D → posição na tela (px), ou null se estiver atrás da câmera. */
export function project(p: V3, cam: Camera, w: number, h: number) {
  const { r, u } = cameraBasis(cam.fwd)
  const d: V3 = [p[0] - cam.pos[0], p[1] - cam.pos[1], p[2] - cam.pos[2]]
  const z = d[0] * cam.fwd[0] + d[1] * cam.fwd[1] + d[2] * cam.fwd[2]
  if (z < 2) return null
  const ty = Math.tan(cam.fovY / 2), tx = ty * (w / h)
  const x = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / (z * tx)
  const y = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / (z * ty)
  return { x: ((x + 1) / 2) * w, y: ((1 - y) / 2) * h, z }
}

export class LungRenderer {
  private gl: WebGL2RenderingContext
  private prog: WebGLProgram
  private loc: Record<string, WebGLUniformLocation | null> = {}
  private texVol: WebGLTexture | null = null
  private texId: WebGLTexture | null = null
  private texDen: WebGLTexture | null = null
  private vao: WebGLVertexArrayObject
  size: V3 = [1, 1, 1]
  private vox: V3 = [1, 1, 1]

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('Este navegador não tem WebGL2.')
    this.gl = gl
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s) || gl.getError()} (contexto perdido: ${gl.isContextLost()})`)
      return s
    }
    const p = gl.createProgram()!
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS))
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'erro no programa')
    this.prog = p
    for (const n of ['uVol', 'uId', 'uDen', 'uSize', 'uVox', 'uCam', 'uF', 'uR', 'uU', 'uTan', 'uSel', 'uHover', 'uTime', 'uNear', 'uStep', 'uCutZ', 'uVesT', 'uShowVes', 'uShowAir', 'uShowEmph'])
      this.loc[n] = gl.getUniformLocation(p, n)
    this.vao = gl.createVertexArray()!
  }

  setVolume(v: Volume3D) {
    const gl = this.gl
    if (this.texVol) gl.deleteTexture(this.texVol)
    if (this.texId) gl.deleteTexture(this.texId)
    if (this.texDen) gl.deleteTexture(this.texDen)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)

    this.texVol = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_3D, this.texVol)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, v.nx, v.ny, v.nz, 0, gl.RGBA, gl.UNSIGNED_BYTE, v.tex)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE)

    this.texId = gl.createTexture()
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_3D, this.texId)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8UI, v.nx, v.ny, v.nz, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, v.ids)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE)

    this.texDen = gl.createTexture()
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_3D, this.texDen)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, v.nx, v.ny, v.nz, 0, gl.RED, gl.UNSIGNED_BYTE, v.density)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE)

    this.vox = v.vox
    this.size = [v.nx * v.vox[0], v.ny * v.vox[1], v.nz * v.vox[2]]
  }

  draw(cam: Camera, o: DrawOptions) {
    const gl = this.gl, L = this.loc
    if (!this.texVol) return
    const { width: w, height: h } = this.canvas
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.prog)
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, this.texVol)
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, this.texId)
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, this.texDen)
    gl.uniform1i(L.uVol, 0)
    gl.uniform1i(L.uId, 1)
    gl.uniform1i(L.uDen, 2)
    gl.uniform3fv(L.uSize, this.size)
    gl.uniform3fv(L.uVox, this.vox)
    const { r, u } = cameraBasis(cam.fwd)
    gl.uniform3fv(L.uCam, cam.pos)
    gl.uniform3fv(L.uF, cam.fwd)
    gl.uniform3fv(L.uR, r)
    gl.uniform3fv(L.uU, u)
    const ty = Math.tan(cam.fovY / 2)
    gl.uniform2f(L.uTan, ty * (w / h), ty)
    gl.uniform1f(L.uSel, o.sel)
    gl.uniform1f(L.uHover, o.hover)
    gl.uniform1f(L.uTime, o.time)
    gl.uniform1f(L.uNear, o.near)
    gl.uniform1f(L.uStep, o.step)
    gl.uniform1f(L.uCutZ, o.cutZ)
    gl.uniform1f(L.uVesT, o.vesselT)
    gl.uniform1f(L.uShowVes, o.showVessels ? 1 : 0)
    gl.uniform1f(L.uShowAir, o.showAirways ? 1 : 0)
    gl.uniform1f(L.uShowEmph, o.showEmph ? 1 : 0)
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** Tempo real de um quadro na placa de vídeo (ms): desenha e espera terminar. */
  timeDraw(cam: Camera, o: DrawOptions) {
    const t = performance.now()
    this.draw(cam, o)
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, this.px)
    return performance.now() - t
  }
  private px = new Uint8Array(4)

  dispose() {
    const gl = this.gl
    if (this.texVol) gl.deleteTexture(this.texVol)
    if (this.texId) gl.deleteTexture(this.texId)
    if (this.texDen) gl.deleteTexture(this.texDen)
    gl.deleteProgram(this.prog)
  }
}
