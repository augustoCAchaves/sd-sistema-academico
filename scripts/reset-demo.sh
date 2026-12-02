#!/usr/bin/env bash
# Volta os dois bancos ao estado inicial da demo (vagas do seed, nenhuma matrícula).
set -euo pipefail
cd "$(dirname "$0")/.."
# A imagem de runtime é distroless (sem shell); os scripts rodam pela imagem de migrate.
docker compose run --rm -T matricula-migrate node dist/limpar.js
docker compose run --rm -T registro-migrate node dist/seed.js
