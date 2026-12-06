#!/usr/bin/env bash
# Baixa 3 pacientes do LCTSC (TCIA) — CT + contorno do especialista (RTSTRUCT).
# Uso: bash scripts/baixar_dados.sh      (rode na raiz do projeto)
set -euo pipefail

API="https://services.cancerimagingarchive.net/nbia-api/services/v1/getImage?SeriesInstanceUID="

# paciente | série | SeriesInstanceUID
SERIES=(
  "LCTSC-Train-S1-001 CT       1.3.6.1.4.1.14519.5.2.1.7014.4598.330486033168582850130357263530"
  "LCTSC-Train-S1-001 RTSTRUCT 1.3.6.1.4.1.14519.5.2.1.7014.4598.267594131248797648024467762948"
  "LCTSC-Train-S2-001 CT       1.3.6.1.4.1.14519.5.2.1.7014.4598.153997523296975198691589390386"
  "LCTSC-Train-S2-001 RTSTRUCT 1.3.6.1.4.1.14519.5.2.1.7014.4598.284577948340927284283303533107"
  "LCTSC-Train-S3-001 CT       1.3.6.1.4.1.14519.5.2.1.7014.4598.112579859666157974183752581661"
  "LCTSC-Train-S3-001 RTSTRUCT 1.3.6.1.4.1.14519.5.2.1.7014.4598.225838432888111624925452649725"
)

for linha in "${SERIES[@]}"; do
  read -r paciente serie uid <<<"$linha"
  destino="data/$paciente/$serie"
  if [ -d "$destino" ] && [ -n "$(ls -A "$destino" 2>/dev/null)" ]; then
    echo "já existe: $destino"; continue
  fi
  mkdir -p "$destino"
  echo "baixando $paciente $serie..."
  curl -sfL -o "$destino.zip" "$API$uid"
  unzip -q -o "$destino.zip" -d "$destino"
  rm "$destino.zip"
done

du -sh data/*
