#!/usr/bin/env bash
# Gera docs/relatorio/relatorio.pdf a partir do HTML, com Chromium headless em container.
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/docs:/docs" \
  -v /usr/share/fonts:/usr/share/fonts/host:ro zenika/alpine-chrome:124 \
  --no-sandbox --no-pdf-header-footer --virtual-time-budget=5000 \
  --print-to-pdf=/docs/relatorio/relatorio.pdf file:///docs/relatorio/relatorio.html 2>/dev/null
pdfinfo docs/relatorio/relatorio.pdf | grep -E 'Pages|Page size'
