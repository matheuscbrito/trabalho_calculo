// Renderização do pulmão por ray marching (WebGL2).
//
// Para cada pixel sai um raio r(t) = o + t·d da câmera. Andamos por ele lendo a textura 3D, que
// guarda em cada ponto a distância com sinal d até cada superfície. Como nenhuma superfície está mais
// perto que |d|, o passo pode ser do tamanho de |d| (onde não há nada, o raio corre). Quando d troca de
// sinal entre dois passos, o ponto exato sai por interpolação linear, e a superfície é iluminada com a
// normal n = −∇d / ‖∇d‖: o mesmo gradiente da etapa 1, agora em três variáveis.
//
// O visual imita o que o médico vê numa broncoscopia: fundo preto, uma lanterna presa à câmera que
// enfraquece com 1/r², brilho de tecido úmido (GGX + Fresnel) e relevo tirado da própria densidade da
// tomografia. Os bolsões e os vasos são paredes translúcidas: o raio passa por elas acumulando cor.
//
// Quando a câmera entra num bolsão a cena vira uma endoscopia: a parede de dentro fica opaca,
// úmida (uma película de muco por cima do tecido, com brilho próprio), com capilares; a única luz é a da ponta da câmera, num facho que cai com 1/r², faz sombra nas dobras e
// deixa o fundo escuro. A lente é grande-angular com distorção em barril e imagem redonda.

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
  cutZ?: number // (antigo) corte horizontal em mm; use cutAxis/cutPos
  cutAxis?: number // 0 sem corte · 1 axial (tira z > cutPos) · 2 coronal (tira y < cutPos) · 3 sagital (tira x < cutPos)
  cutPos?: number // mm
  vesselT?: number // (antigo, sem efeito)
  showVessels: boolean
  showAirways: boolean
  showEmph: boolean
  inside: number // 0..1: quanto a câmera está dentro de um bolsão (suavizado no tempo)
  lens: number // 0..1: ótica do endoscópio (vinheta, distorção), cresce durante a entrada
  insideRange: number // alcance da lanterna dentro do bolsão (mm)
  lamp?: number // intensidade da lanterna dentro do bolsão (1 = normal)
  only?: number // mapa: desenha só este bolsão, sozinho, sem o resto do pulmão
  box0?: V3 // mapa: caixa do bolsão (mm)
  box1?: V3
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
uniform float uSel, uHover, uTime, uNear, uStep, uCutAxis, uCutPos;
uniform vec2 uRes;
uniform float uShowVes, uShowAir, uShowEmph;
uniform float uInside, uInRange, uLens, uLamp;
uniform float uOnly;
uniform vec3 uBox0, uBox1;
in vec2 vUv;
out vec4 outColor;

const float SDR = 12.0; // alcance da distância guardada (mm): o byte 128 é a superfície
const float PI = 3.14159265;
const vec3 EMPH = vec3(1.0, 0.48, 0.24);       // laranja do bolsão em foco
const vec3 WALL = vec3(0.74, 0.55, 0.52);      // parede do bolsão: tecido rosado-acinzentado
const vec3 VESSEL = vec3(0.42, 0.13, 0.15);    // vasos: vermelho escuro, pouco saturado
const vec3 MUCOSA = vec3(0.84, 0.58, 0.55);    // brônquios: mucosa clara
const vec3 PLEURA = vec3(0.80, 0.50, 0.46);    // parede do bolsão vista por dentro: rosa-salmão
const vec3 CAPIL = vec3(0.50, 0.06, 0.08);     // capilares

// distância com sinal (mm, + dentro) de cada campo: r pulmão, g vias aéreas, b bolsões, a vasos
vec4 S(vec3 p) { return (texture(uVol, p / uSize) * 255.0 - 128.0) * (SDR / 127.0); }
float den(vec3 p) { return texture(uDen, p / uSize).r; }
float fld(vec3 p, int k) {
  vec4 s = S(p);
  return k == 0 ? s.b : k == 1 ? s.a : k == 2 ? s.g : s.r;
}
// Onde a componente m do campo cruza zero entre ta e tb (fa e fb com sinais opostos): falsa posição
// com o ajuste de Illinois (4 passos). Só a interpolação linear do passo deixava a parede "nadar":
// o erro dependia de onde caía o passo, e o passo muda quando a câmera anda.
float refineHit(vec3 ro, vec3 rd, float ta, float tb, float fa, float fb, vec4 m) {
  int side = 0;
  for (int i = 0; i < 4; i++) {
    float tm = (ta * fb - tb * fa) / (fb - fa);
    float fm = dot(S(ro + rd * tm), m);
    if (fm * fb > 0.0) { tb = tm; fb = fm; if (side == -1) fa *= 0.5; side = -1; }
    else { ta = tm; fa = fm; if (side == 1) fb *= 0.5; side = 1; }
  }
  return (ta * fb - tb * fa) / (fb - fa);
}
// gradiente por diferenças centrais: ∂d/∂x ≈ (d(x+h) − d(x−h)) / 2h, idem em y e z
vec3 grad(vec3 p, int k) {
  vec3 h = uVox * vec3(1.0, 1.0, 0.5);
  return vec3(
    fld(p + vec3(h.x, 0, 0), k) - fld(p - vec3(h.x, 0, 0), k),
    fld(p + vec3(0, h.y, 0), k) - fld(p - vec3(0, h.y, 0), k),
    fld(p + vec3(0, 0, h.z), k) - fld(p - vec3(0, 0, h.z), k)) / (2.0 * h);
}
// o mesmo gradiente na densidade da tomografia (f em HU, normalizada): o relevo vem do exame
// (em z as fatias são grossas e a interpolação entre elas faz degraus: essa derivada pesa menos)
vec3 gradDen(vec3 p) {
  vec3 h = uVox * vec3(1.4, 1.4, 0.75);
  return vec3(
    den(p + vec3(h.x, 0, 0)) - den(p - vec3(h.x, 0, 0)),
    den(p + vec3(0, h.y, 0)) - den(p - vec3(0, h.y, 0)),
    0.3 * (den(p + vec3(0, 0, h.z)) - den(p - vec3(0, 0, h.z)))) / (2.0 * h);
}
bool box(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax, out float t0, out float t1) {
  vec3 inv = 1.0 / rd;
  vec3 a = (bmin - ro) * inv, b = (bmax - ro) * inv;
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

// ruído 3D (valor) para o microrrelevo do tecido, bem mais fino que um voxel
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 x) { return 0.65 * vnoise(x) + 0.35 * vnoise(x * 2.3 + 7.1); }
// ∇(ruído) por diferenças centrais, com 4 amostras em tetraedro
vec3 gradNoise(vec3 x) {
  const float e = 0.12;
  vec3 k1 = vec3(1, -1, -1), k2 = vec3(-1, -1, 1), k3 = vec3(-1, 1, -1), k4 = vec3(1, 1, 1);
  return (k1 * fbm(x + k1 * e) + k2 * fbm(x + k2 * e) + k3 * fbm(x + k3 * e) + k4 * fbm(x + k4 * e)) / (4.0 * e);
}
// tira de um vetor a parte na direção da normal: o que sobra é tangente à superfície
vec3 tangential(vec3 g, vec3 n) { return g - dot(g, n) * n; }
// ruído "em crista": 1 − |2r − 1| é máximo onde r = ½, uma superfície de nível do ruído. Na parede
// isso vira uma rede de linhas finas e tortas, como capilares.
float ridge(vec3 x) { return 1.0 - abs(2.0 * vnoise(x) - 1.0); }

// brilho especular GGX com Fresnel de Schlick (f0 = refletância de frente)
float ggx(vec3 n, vec3 L, vec3 V, float rough, float f0) {
  vec3 H = normalize(L + V);
  float nl = max(dot(n, L), 0.0), nv = max(dot(n, V), 1e-3), nh = max(dot(n, H), 0.0);
  float a2 = rough * rough * rough * rough;
  float D = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = nv / (nv * (1.0 - k) + k) * nl / (nl * (1.0 - k) + k);
  float F = f0 + (1.0 - f0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  return D * G * F / max(4.0 * nv * nl, 1e-3) * nl;
}

// Alcance da lanterna: perto quando a câmera está dentro do pulmão, longe quando orbita por fora.
float lightRange() {
  vec3 c = clamp(uCam, vec3(0.0), uSize);
  float inside = length(c - uCam) < 0.5 ? smoothstep(-2.0, 3.0, S(uCam).r) : 0.0;
  return mix(length(uCam - 0.5 * uSize) * 4.0, 60.0, inside);
}

// Luz de tecido úmido. A lanterna sai da câmera (como num broncoscópio) e cai com 1/r²;
// a parte difusa "enrola" um pouco (luz que atravessa o tecido) e o brilho é GGX com Fresnel de Schlick.
vec3 shade(vec3 p, vec3 n, vec3 rd, vec3 base, float rough, float wrap, float lr, float ao) {
  vec3 lp = uCam + uU * 14.0 + uR * 9.0;
  vec3 Ld = lp - p;
  float d = length(Ld);
  vec3 L = Ld / d;
  float att = 1.0 / (1.0 + (d / lr) * (d / lr));
  vec3 V = -rd, H = normalize(L + V);
  float nl = dot(n, L);
  float dif = max((nl + wrap) / (1.0 + wrap), 0.0);
  float nh = max(dot(n, H), 0.0), nv = max(dot(n, V), 1e-3), nlp = max(nl, 0.0);
  float a2 = rough * rough * rough * rough;
  float D = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = nv / (nv * (1.0 - k) + k) * nlp / (nlp * (1.0 - k) + k);
  float F = 0.03 + 0.97 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  float spec = D * G * F / max(4.0 * nv * nlp, 1e-3) * nlp;
  // luz de preenchimento bem fraca, de cima (cabeça do paciente), para o lado escuro não sumir
  float fill = 0.06 * (0.6 + 0.4 * n.z) * (1.0 - uInside); // dentro do bolsão só a lanterna ilumina
  return base * (dif * att * 1.2 + fill) * ao + vec3(1.0, 0.96, 0.92) * spec * att * 0.9 * ao;
}
// oclusão ambiente: anda ao longo da normal e soma quanto tecido aparece (uma soma de Riemann
// da integral sobre a semiesfera, reduzida à direção da normal)
float occlusion(vec3 p, vec3 n) {
  float o = 0.0;
  for (int i = 1; i <= 4; i++) {
    float h = float(i * i) * 1.6;
    vec4 s = S(p + n * h);
    float m = max(max(s.g, s.a), s.b);
    o += smoothstep(-1.0, 1.0, m) * (1.0 / float(i));
  }
  return clamp(1.0 - 0.42 * o, 0.25, 1.0);
}
// Sombra: anda do ponto até a lanterna; se no caminho o raio sai do bolsão (uma dobra da parede)
// ou cruza um septo, a luz não chega inteira.
float shadowTo(vec3 p, vec3 lp) {
  vec3 dv = lp - p;
  float L = length(dv);
  dv /= L;
  float sh = 1.0, t = 1.0;
  float h = max(0.6, L / 14.0);
  for (int i = 0; i < 14; i++) {
    if (t > L - 0.8) break;
    vec3 q = p + dv * t;
    sh = min(sh, smoothstep(-1.5, 0.2, S(q).b));
    sh -= smoothstep(0.075, 0.13, den(q)) * 0.07;
    t += h;
  }
  return clamp(sh, 0.12, 1.0);
}
// oclusão dentro do bolsão: nas reentrâncias, andando pela normal logo se volta para dentro da parede
float cavityAO(vec3 p, vec3 n) {
  float o = 0.0;
  for (int i = 1; i <= 3; i++) o += (1.0 - smoothstep(0.0, 3.0, S(p + n * float(i) * 1.5).b)) / float(i);
  return clamp(1.0 - 0.45 * o, 0.3, 1.0);
}
// A parede do bolsão vista por dentro, como numa endoscopia.
//  - relevo: gradiente da densidade do exame + duas escalas de ruído (dobras e microrrelevo)
//  - cor: tecido rosado, capilares (cristas do ruído). É ilustração: a tomografia não mostra cor nem
//    vasos desse tamanho; do exame vêm só a forma da parede e o relevo
//  - luz: lanterna na ponta (duas fibras ao lado da lente), facho com borda, 1/r², sombra e oclusão
//  - umidade: tecido fosco por baixo + película de muco lisa por cima (verniz GGX quase espelhado),
//    com espessura variável, por isso o brilho aparece em manchas e se mexe com a câmera
vec3 wetWall(vec3 p, vec3 n, vec3 rd) {
  // tamanho do pixel na parede (mm): um detalhe de frequência f só entra se couber em alguns pixels,
  // senão ele cintila quando a câmera anda (é o mesmo critério de Nyquist da amostragem)
  float w = length(p - uCam) * 2.0 * uTan.y / uRes.y;
  float k1 = 1.0 - smoothstep(0.18, 0.45, w * 0.7), k2 = 1.0 - smoothstep(0.18, 0.45, w * 2.4);
  float kc = 1.0 - smoothstep(0.15, 0.4, w * 0.95);
  // o relevo do exame vem de voxels de 1 × 1 × 3 mm: de perto vira degraus, então ele pesa menos
  // e o relevo fino fica com o ruído, que é contínuo
  vec3 b = tangential(gradDen(p - n * uVox.x * 1.5), n) * 1.2 + tangential(gradNoise(p * 0.7), n) * 0.5 * k1 + tangential(gradNoise(p * 2.4 + 3.0), n) * 0.14 * k2;
  vec3 nb = normalize(n - b);
  // vasos maiores e mais escuros em manchas (onde passam), capilares finos e claros no resto;
  // a crista engrossa com o pixel, para a linha nunca ficar mais fina que ele
  float patchy = smoothstep(0.35, 0.7, vnoise(p * 0.12 + 21.0));
  float aw = clamp(w * 0.3, 0.0, 0.03);
  float cap = max(smoothstep(0.955 - aw, 0.988, ridge(p * 0.3)) * mix(0.35, 1.0, patchy), 0.35 * kc * smoothstep(0.965 - aw, 0.992, ridge(p * 0.95 + 11.0)) * patchy);
  vec3 base = PLEURA * mix(0.8, 1.12, fbm(p * 0.2));
  base = mix(base, CAPIL, cap * 0.6);

  vec3 lp = uCam + uU * 1.2 + uR * 1.6 + uF * 0.5;
  vec3 Ld = lp - p;
  float d = length(Ld);
  vec3 L = Ld / d, V = -rd;
  float att = 1.0 / (1.0 + (d / uInRange) * (d / uInRange));
  float cone = mix(0.16, 1.0, smoothstep(0.40, 0.93, dot(-L, uF)));
  float lit = att * cone * shadowTo(p + n * 0.5, lp) * uLamp;
  float ao = cavityAO(p, n);

  float nl = dot(nb, L);
  float dif = max((nl + 0.25) / 1.25, 0.0);
  // luz que entra no tecido e sai avermelhada (o sangue absorve o verde e o azul): mais visível de lado
  vec3 sss = base * vec3(1.0, 0.30, 0.26) * pow(1.0 - clamp(nl, 0.0, 1.0), 2.0) * 0.4;
  float spec = ggx(nb, L, V, 0.5, 0.03);
  float film = fbm(p * 0.5 + 5.0);
  vec3 nc = normalize(n - b * 0.3); // o muco alisa o relevo
  spec *= mix(0.5, 1.0, k2);
  // brilho do muco: onde a parede dobra forte (a normal muda muito dentro de um pixel) o reflexo fica
  // mais espalhado, senão vira pontinhos brancos que piscam (aliasing especular)
  float bend = length(b) + (1.0 - k2) * 0.5;
  float cr = clamp(mix(0.14, 0.32, film) + 0.35 * bend, 0.14, 0.6);
  float coat = min(ggx(nc, L, V, cr, 0.02), 6.0) * smoothstep(0.2, 0.5, film + 0.15);
  return (base * dif * 1.05 + sss) * lit * ao + vec3(1.0, 0.97, 0.93) * (spec * 0.35 + coat * 1.1) * lit;
}

// exposição: perto de 0 é quase linear e os brilhos fortes saturam suavemente em vez de estourar
vec3 filmic(vec3 c) { return 1.0 - exp(-max(c, 0.0) * 1.25); }

// Mapa: um bolsão sozinho, translúcido dos dois lados (a câmera aparece por dentro dele),
// com a luz de um ponto fixo. O raio só anda dentro da caixa do bolsão.
vec3 miniMap(vec3 ro, vec3 rd) {
  vec3 bg = vec3(0.03, 0.038, 0.05);
  vec3 b0 = max(uBox0, vec3(0.0)), b1 = min(uBox1, uSize);
  vec3 inv = 1.0 / rd;
  vec3 qa = (b0 - ro) * inv, qb = (b1 - ro) * inv;
  vec3 lo = min(qa, qb), hi = max(qa, qb);
  float t0 = max(max(lo.x, lo.y), lo.z), t1 = min(min(hi.x, hi.y), hi.z);
  if (t1 <= max(t0, 0.0)) return bg;
  float st = max(0.3, length(b1 - b0) / 500.0);
  float t = max(t0, 0.0);
  float pE = S(ro + rd * t).b;
  vec3 col = vec3(0.0);
  float a = 0.0;
  float lr = length(uCam - 0.5 * (b0 + b1)) * 4.0;
  for (int i = 0; i < 1600; i++) {
    float sk = max(st, abs(pE) * 0.85);
    t += sk;
    if (t > t1 || a > 0.97) break;
    vec3 p = ro + rd * t;
    float e = S(p).b;
    if (e * pE < 0.0) {
      bool entering = e > pE;
      p = ro + rd * (t - sk * e / (e - pE));
      uint id = idAt(p + (entering ? rd : -rd) * uVox.x * 1.5);
      if (id == 0u) id = idAt(p + (entering ? rd : -rd) * uVox.x * 3.0);
      if (abs(float(id) - uOnly) < 0.5) {
        vec3 n = -normalize(grad(p, 0) + 1e-6);
        if (dot(n, rd) > 0.0) n = -n;
        float fr = pow(1.0 - abs(dot(n, rd)), 2.0);
        vec3 c = shade(p, n, rd, mix(WALL, EMPH, 0.7), 0.4, 0.5, lr, 1.0) + fr * EMPH * 0.25;
        float al = (entering ? 0.3 : 0.18) + 0.45 * fr;
        col += (1.0 - a) * c * al; a += (1.0 - a) * al;
      }
    }
    pE = e;
  }
  return filmic(col) + bg * (1.0 - a);
}


// O corte: no plano aparece a fatia da tomografia (no corte axial, exatamente a fatia do exame, sem
// misturar com a vizinha), com o contorno do pulmão e dos bolsões desenhados por cima. A largura da
// linha é de ~1 pixel na tela: px = mm por pixel na distância t.
vec3 cutFace(vec3 p, float t, int ax) {
  vec3 q = p;
  if (ax == 1) q.z = (floor(uCutPos / uVox.z) + 0.5) * uVox.z;
  float d = den(q);
  vec3 c = vec3(pow(d, 1.15)) * vec3(0.95, 0.98, 1.02) + 0.012;
  vec4 s = S(q);
  float px = max(0.15, t * 2.0 * uTan.y / uRes.y);
  float inL = smoothstep(-px, px, s.r);
  c = mix(c, c * vec3(0.82, 0.94, 1.18) + vec3(0.0, 0.012, 0.035), inL * 0.7);
  c = mix(c, vec3(0.36, 0.64, 1.0), (1.0 - smoothstep(0.5 * px, 1.6 * px, abs(s.r))) * 0.75);
  if (uShowVes > 0.5) c = mix(c, vec3(0.86, 0.32, 0.36) * (0.5 + 0.7 * d), smoothstep(-px, px, s.a) * 0.35 * inL);
  if (uShowEmph > 0.5) {
    uint id = idAt(q);
    bool sel = uSel > 0.5 && abs(float(id) - uSel) < 0.5;
    float inE = smoothstep(-px, px, s.b);
    c = mix(c, EMPH * (sel ? 1.0 : 0.85), inE * (sel ? 0.6 : 0.42));
    c = mix(c, sel ? vec3(1.0, 0.85, 0.6) : vec3(1.0, 0.6, 0.32), 1.0 - smoothstep(0.6 * px, 1.8 * px, abs(s.b)));
  }
  return c;
}

void main() {
  // lente de endoscópio: grande-angular com distorção em barril (cresce com o quadrado do raio)
  vec2 asp = vec2(uTan.x / uTan.y, 1.0);
  vec2 uv = vUv * (1.0 + 0.12 * uLens * dot(vUv * asp, vUv * asp));
  vec3 rd = normalize(uF + uv.x * uTan.x * uR + uv.y * uTan.y * uU);
  rd += vec3(1e-6);
  if (uOnly > 0.5) { outColor = vec4(miniMap(uCam, rd), 1.0); return; }
  vec3 ro = uCam;
  vec3 col = vec3(0.0);
  float a = 0.0;
  int ax = int(uCutAxis + 0.5);
  vec3 bmin = vec3(0.0), bmax = uSize;
  if (ax == 1) bmax.z = min(bmax.z, uCutPos);
  if (ax == 2) bmin.y = max(bmin.y, uCutPos);
  if (ax == 3) bmin.x = max(bmin.x, uCutPos);
  float t0, t1;
  float rr = length(vUv * asp);
  if (!box(ro, rd, bmin, bmax, t0, t1)) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float lr = lightRange();

  float t = max(t0, uNear);
  // o raio entra na parte que sobrou pela face do corte: ali está a fatia, opaca
  if (ax > 0 && t0 > uNear) {
    vec3 pc = ro + rd * t0;
    float off = ax == 1 ? pc.z - uCutPos : ax == 2 ? pc.y - uCutPos : pc.x - uCutPos;
    if (abs(off) < 0.05) {
      vec3 c = cutFace(pc, t0, ax);
      c *= 1.0 - 0.28 * smoothstep(0.55, 1.8, rr);
      outColor = vec4(c, 1.0);
      return;
    }
  }

  vec4 s = S(ro + rd * t);
  float pE = s.b, pV = s.a, pA = s.g, pR = s.r;
  bool inVessel = pV > 0.0; // câmera dentro de um vaso: atravessa sem desenhar a parede por dentro
  bool camIn = uInside > 0.01 && pE > 0.0; // o raio começa dentro do bolsão: a primeira parede é opaca
  bool hit = false;
  float st = uStep;
  float walls = 0.0; // paredes de bolsão já atravessadas (as de trás contam menos)
  for (int i = 0; i < 1200; i++) {
    // passo: a superfície desenhada mais perto está a pelo menos |d| (dentro do bolsão, passo fino por causa dos septos)
    float dmin = abs(pR);
    if (uShowEmph > 0.5) dmin = pE > 0.0 ? 0.0 : min(dmin, -pE);
    if (uShowVes > 0.5) dmin = min(dmin, abs(pV));
    if (uShowAir > 0.5) dmin = min(dmin, abs(pA));
    st = max(uStep, dmin * 0.8);
    t += st;
    if (t > t1 || a > 0.97) break;
    vec3 p = ro + rd * t;
    s = S(p);
    float e = s.b, v = s.a, ai = s.g, r = s.r;

    // película do pulmão: fina, quase invisível de frente e azul nas bordas (Fresnel)
    if (r * pR < 0.0) {
      vec3 ph = ro + rd * refineHit(ro, rd, t - st, t, pR, r, vec4(1, 0, 0, 0));
      vec3 n = normalize(grad(ph, 3) + 1e-6);
      float c0 = abs(dot(n, rd));
      float fr = pow(1.0 - c0, 3.0);
      float al = 0.012 + 0.4 * fr;
      vec3 c = mix(vec3(0.10, 0.28, 0.70), vec3(0.52, 0.80, 1.0), fr);
      c *= exp(-t / 1400.0);
      col += (1.0 - a) * c * al; a += (1.0 - a) * al;
    }

    // bolsão de enfisema: parede translúcida. De frente quase se vê através dela;
    // de lado a parede fica opaca, porque o raio atravessa mais tecido (Fresnel).
    if (uShowEmph > 0.5 && e * pE < 0.0) {
      float th = refineHit(ro, rd, t - st, t, pE, e, vec4(0, 0, 1, 0)); // onde d = 0
      vec3 ph = ro + rd * th;
      vec3 n = -normalize(grad(ph, 0) + 1e-6);
      if (dot(n, rd) > 0.0) n = -n;
      bool entering = e > pE;
      uint id = idAt(ph + (entering ? rd : -rd) * uVox.x * 1.2);
      if (id == 0u) id = idAt(ph + (entering ? rd : -rd) * uVox.x * 2.5);
      float fid = float(id);
      bool sel = uSel > 0.5 && abs(fid - uSel) < 0.5;
      bool hov = uHover > 0.5 && abs(fid - uHover) < 0.5;
      // relevo leve tirado da densidade real, só nas paredes da frente
      vec3 nb = n;
      float dn = den(ph);
      if (walls < 1.5) nb = normalize(n - tangential(gradDen(ph), n) * 1.6);
      vec3 base = WALL * mix(0.86, 1.12, smoothstep(0.02, 0.12, dn));
      base = mix(base, EMPH, sel ? 0.88 : hov ? 0.7 : 0.5);
      if (uSel > 0.5 && !sel && !hov) base = mix(WALL, vec3(0.55), 0.35) * mix(0.86, 1.12, smoothstep(0.02, 0.12, dn));
      float fr = pow(1.0 - abs(dot(n, rd)), 2.0);
      vec3 c = shade(ph, nb, rd, base, 0.34, 0.45, lr, 1.0);
      float glow = sel ? 0.28 + 0.12 * sin(uTime * 3.0) : hov ? 0.25 : 0.0;
      c += glow * EMPH + fr * EMPH * (sel || hov ? 0.7 : 0.25);
      float al = (0.36 + 0.58 * fr) * (entering ? 1.0 : 0.55) / (1.0 + 0.6 * walls);
      if (sel || hov) al = max(al, 0.5);
      if (camIn && walls < 0.5 && !entering) {
        // parede do bolsão em que a câmera está: vira superfície opaca, vista como numa endoscopia
        vec3 nw = normalize(grad(ph, 0) + 1e-6); // d cresce para dentro: ∇d aponta para a câmera
        if (dot(nw, rd) > 0.0) nw = -nw;
        c = mix(c, wetWall(ph, nw, rd), uInside);
        al = mix(al, 1.0, uInside);
      }
      col += (1.0 - a) * c * al; a += (1.0 - a) * al;
      walls += 1.0;
    }
    // dentro do bolsão sobra o que não se rompeu: septos finos, onde a densidade sobe um pouco
    if (uShowEmph > 0.5 && e > 1.0) {
      float dn = den(p);
      float al = smoothstep(0.055, 0.11, dn) * mix(0.06, 0.1, uInside) * st;
      float lt = 1.0 / (1.0 + (t / uInRange) * (t / uInRange));
      vec3 sc = mix(WALL * 0.35, PLEURA * 0.8 * lt * uLamp, uInside);
      col += (1.0 - a) * sc * al; a += (1.0 - a) * al;
    }

    // vasos: superfície translúcida, que some com a distância e não esconde os bolsões atrás
    if (uShowVes > 0.5 && !inVessel && v > 0.0 && pV <= 0.0) {
      vec3 ph = ro + rd * refineHit(ro, rd, t - st, t, pV, v, vec4(0, 0, 0, 1));
      vec3 n = -normalize(grad(ph, 1) + 1e-6);
      if (dot(n, rd) > 0.0) n = -n;
      float fr = pow(1.0 - abs(dot(n, rd)), 2.0);
      vec3 c = shade(ph, n, rd, VESSEL, 0.42, 0.3, lr, 1.0);
      float al = (0.3 + 0.5 * fr) * mix(1.0, 0.4, smoothstep(60.0, 380.0, t));
      col += (1.0 - a) * c * al; a += (1.0 - a) * al;
    }
    if (inVessel && v <= 0.0) inVessel = false;

    if (uShowAir > 0.5 && ai * pA < 0.0 && ai > pA) { hit = true; pE = e; pV = v; pA = ai; pR = r; break; }
    pE = e; pV = v; pA = ai; pR = r;
  }

  vec3 outc = col;
  if (hit) {
    // interpolação linear no último passo e duas bisseções: acha t com d(o + t·d) = 0
    float ta = t - st, tb = t;
    float fa = pA, fb;
    float th = ta;
    for (int j = 0; j < 3; j++) {
      float tm = 0.5 * (ta + tb);
      float fm = fld(ro + rd * tm, 2);
      if ((fm < 0.0) == (fa < 0.0)) { ta = tm; fa = fm; } else tb = tm;
    }
    fb = fld(ro + rd * tb, 2);
    th = ta + (tb - ta) * fa / (fa - fb + 1e-6);
    vec3 p = ro + rd * th;
    vec3 n = -normalize(grad(p, 2) + 1e-6); // d cai para fora: −∇d aponta para fora
    if (dot(n, rd) > 0.0) n = -n;
    // mucosa: relevo pelo gradiente da densidade (cartilagens, dobras) e um ruído fino de superfície
    vec3 b = tangential(gradDen(p - n * uVox.x), n) * 2.2 + tangential(gradNoise(p * 1.6), n) * 0.18;
    vec3 nb = normalize(n - b);
    float dn = den(p - n * uVox.x * 1.5);
    vec3 base = MUCOSA * mix(0.75, 1.1, smoothstep(0.2, 0.7, dn)) * mix(0.9, 1.05, fbm(p * 0.35));
    vec3 c = shade(p, nb, rd, base, 0.32, 0.35, lr, occlusion(p, n));
    outc = col + (1.0 - a) * c;
  }
  // exposição filmica e uma vinheta leve, como na imagem de uma ótica
  outc = filmic(outc);
  outc *= 1.0 - mix(0.28, 0.38, uLens) * smoothstep(mix(0.55, 0.75, uLens), 1.8, rr);
  // imagem redonda da ótica, com borda preta: na entrada o círculo vem de fora e fecha até o tamanho final
  float rim = mix(3.2, 1.5, uLens);
  outc *= 1.0 - smoothstep(rim, rim + 0.4, rr);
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
    for (const n of ['uVol', 'uId', 'uDen', 'uSize', 'uVox', 'uCam', 'uF', 'uR', 'uU', 'uTan', 'uSel', 'uHover', 'uTime', 'uNear', 'uStep', 'uCutAxis', 'uCutPos', 'uRes', 'uShowVes', 'uShowAir', 'uShowEmph', 'uInside', 'uInRange', 'uLens', 'uLamp', 'uOnly', 'uBox0', 'uBox1'])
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

  draw(cam: Camera, o: DrawOptions, w = this.canvas.width, h = this.canvas.height) {
    const gl = this.gl, L = this.loc
    if (!this.texVol) return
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
    const legacy = o.cutZ !== undefined && o.cutZ < this.size[2]
    gl.uniform1f(L.uCutAxis, o.cutAxis ?? (legacy ? 1 : 0))
    gl.uniform1f(L.uCutPos, o.cutPos ?? (legacy ? o.cutZ! : 0))
    gl.uniform2f(L.uRes, w, h)
    gl.uniform1f(L.uShowVes, o.showVessels ? 1 : 0)
    gl.uniform1f(L.uShowAir, o.showAirways ? 1 : 0)
    gl.uniform1f(L.uShowEmph, o.showEmph ? 1 : 0)
    gl.uniform1f(L.uInside, o.inside)
    gl.uniform1f(L.uLens, o.lens)
    gl.uniform1f(L.uOnly, o.only ?? 0)
    gl.uniform3fv(L.uBox0, o.box0 ?? [0, 0, 0])
    gl.uniform3fv(L.uBox1, o.box1 ?? this.size)
    gl.uniform1f(L.uInRange, o.insideRange)
    gl.uniform1f(L.uLamp, o.lamp ?? 1)
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** Desenha uma vez, fora da tela, e devolve a imagem (o mapa do bolsão é estático). */
  renderImage(cam: Camera, o: DrawOptions, w: number, h: number): ImageData | null {
    const gl = this.gl
    if (!this.texVol) return null
    const tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    const fb = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    this.draw(cam, o, w, h)
    const px = new Uint8Array(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(fb)
    gl.deleteTexture(tex)
    // a placa de vídeo entrega de baixo para cima: inverte as linhas
    const img = new ImageData(w, h)
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4)
    return img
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
