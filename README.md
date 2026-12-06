# Volume pulmonar por TC — Cálculo II

Segmentar o pulmão numa tomografia e estimar o volume **só com Cálculo II**
(derivadas parciais, gradiente, otimização, Lagrange e integral), comparando
com o contorno feito por especialistas.

Aplicação web em **TypeScript** (no lugar do Streamlit do plano original).

## Dataset — LCTSC (TCIA)

[Lung CT Segmentation Challenge 2017](https://www.cancerimagingarchive.net/collection/lctsc/):
60 CTs de tórax em DICOM, cada um com um **RTSTRUCT** que traz os contornos
`Lung_L` e `Lung_R` desenhados por especialistas — o nosso gabarito.
Licença CC BY 3.0 (citar a TCIA e o LCTSC).

Usamos 3 pacientes, um de cada instituição:

| Paciente | Fatias | Pixel (mm) | Espessura (mm) | Gabarito: Lung_L + Lung_R |
|---|---|---|---|---|
| LCTSC-Train-S1-001 | 140 | 0,977 | 3,0 | 1,79 + 2,29 = **4,08 L** |
| LCTSC-Train-S2-001 | 160 | 0,977 | 2,5 | 2,82 + 2,61 = **5,43 L** |
| LCTSC-Train-S3-001 | 204 | 1,172 | 2,0 | 1,29 + 1,72 = **3,01 L** |

Volume do gabarito = Σ (área do contorno pela fórmula do laço) × espessura.

### Baixar os dados

Os 3 exames já estão no repositório, em `data/` (~260 MB): basta clonar.
O app publicado lê os arquivos direto do GitHub (`raw.githubusercontent.com`).
Para baixar de novo da TCIA, na raiz do projeto:

```bash
bash scripts/baixar_dados.sh
```

Estrutura gerada:

```
data/
└── LCTSC-Train-S1-001/
    ├── CT/          # ~140 fatias .dcm (HU = pixel × RescaleSlope + RescaleIntercept)
    └── RTSTRUCT/    # 1 .dcm com os contornos (Lung_L, Lung_R, Heart, ...)
```

> O arquivo `.tcia` que o site da TCIA baixa é só um **manifesto** (lista de
> séries) para o TCIA Data Retriever — ele baixaria os 60 pacientes (~5 GB).
> O script acima usa a API pública e pega só os 3.

## Pipeline (5 etapas)

1. **Leitura** — DICOM → matriz f(x, y) em HU por fatia
2. **Gradiente** — ∇f por diferenças finitas; |∇f| acende a borda
3. **Limiar ótimo** — c* = argmax_c (1/|γ_c|) ∫_γc ‖∇f‖ ds → máscara → área A(z)
4. **Ajuste** — polinômio em A(z) minimizando E(a), com Lagrange impondo A(z₀) = A(z_f) = 0
5. **Volume** — V = ∫ A(z) dz, comparado com o gabarito

### Resultados atuais (grau 6)

| Paciente | c* | Nosso (∫ A dz) | Gabarito | Erro |
|---|---|---|---|---|
| S1-001 | −400 HU | 3,73 L | 4,08 L | −8,6% |
| S2-001 | −360 HU | 5,09 L | 5,43 L | −6,3% |
| S3-001 | −380 HU | 3,04 L | 3,01 L | +1,0% |

Limitação visível: a traqueia entra na máscara (está ligada aos pulmões em 3D).

## Rodar o app

Precisa de Node 20+:

```bash
cd app
npm install
npm run dev
```

Abre em http://localhost:5173. Tudo roda no navegador: o DICOM é lido e o pipeline
inteiro é calculado num Web Worker (~2 s por exame).

A página inicial explica as 5 etapas (o que fazemos, a fórmula, por que funciona). Em **Testar a ferramenta**,
o card **Cálculo ao vivo** mostra cada conta com os números reais: passe o mouse na fatia para escolher o pixel
(clique para fixar). Etapas 1–3 usam o pixel, a 4 usa a fatia e a 5 o exame inteiro.

Atalhos: **← →** ou roda do mouse trocam de fatia · **1–5** trocam de etapa ·
na pilha 3D, mover o mouse sobe/desce e arrastar gira.

## Estrutura

```
projeto-calculo/
├── data/                       # exames DICOM + index.json
├── scripts/baixar_dados.sh     # download dos 3 pacientes
└── app/                        # aplicação web (Vite + React + TypeScript)
    ├── vite.config.ts          # serve ../data em /data no modo dev e gera data/index.json
    └── src/
        ├── lib/
        │   ├── dicom.ts        # Etapa 1: DICOM → f(x, y) em HU; RTSTRUCT → contornos
        │   ├── pipeline.ts     # Etapas 2–5: gradiente, c*, máscara, Lagrange, volume
        │   ├── types.ts        # contrato entre o Worker e a interface
        │   └── ui.ts           # etapas, formatação, animações
        ├── worker.ts           # roda o pipeline fora da thread da interface
        ├── components/         # Intro (página inicial), CalcCard (cálculo ao vivo), Viewer, Stack3D,
        │                       # ProfileChart, ThresholdChart, StepPanel, VolumeCard, Tex
        └── App.tsx
```

Onde cada frente mexe:

- **Segmentação:** `gradientMagnitude`, `thresholdCurve` e `segment` em `src/lib/pipeline.ts`
- **Modelagem e validação:** `fitConstrained` e `riemannVolume` no mesmo arquivo
- **App e seminário:** `src/components/` e `src/styles.css`
