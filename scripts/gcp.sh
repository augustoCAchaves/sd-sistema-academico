#!/usr/bin/env bash
# Deploy em serviços gerenciados do GCP (Cloud Run + Cloud SQL). Uso: scripts/gcp.sh <comando>
#   setup                   APIs, Artifact Registry, service account e segredos (uma vez)
#   build [comp...]         docker build + push das imagens para o Artifact Registry
#   deploy [comp...]        migrations (Cloud Run Jobs) e deploy dos serviços no Cloud Run
#   reset                   volta os bancos ao estado inicial da demo (jobs de seed/limpeza)
#   status                  serviços, URLs e jobs
#   logs <comp>             últimas linhas de log do serviço (Cloud Logging)
#   cair | voltar           tira o registro-service do ar / devolve (queda real)
#   ligar | desligar        Cloud SQL ligado + 1 instância quente | tudo em zero (sem custo de CPU)
# comp: registro | matricula | gateway | frontend   (padrão: todos)
#
# Segredos e senhas vêm do .env.cloudrun (não versionado). Na criação o script
# configura cada serviço; depois disso só troca a imagem, para não apagar o que
# for ajustado no painel do Cloud Run.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env.cloudrun; set +a

PROJETO=$GCP_PROJECT
REGIAO=$GCP_REGION
NUMERO=$(gcloud projects describe "$PROJETO" --format='value(projectNumber)')
REPO=$REGIAO-docker.pkg.dev/$PROJETO/sd-academico
CONEXAO_SQL=$PROJETO:$REGIAO:$SQL_INSTANCE
SA=sd-academico-run@$PROJETO.iam.gserviceaccount.com
TODOS=(registro matricula gateway frontend)

declare -A SERVICO=([registro]=registro-service [matricula]=matricula-service [gateway]=api-gateway [frontend]=frontend)
declare -A DOCKERFILE=([registro]=services/registro-service/Dockerfile [matricula]=services/matricula-service/Dockerfile
                       [gateway]=apps/api-gateway/Dockerfile [frontend]=apps/frontend/Dockerfile)
declare -A PORTA=([registro]=50052 [matricula]=50051 [gateway]=3000 [frontend]=8080)

# URL determinística do Cloud Run: https://<serviço>-<número do projeto>.<região>.run.app
host() { echo "${SERVICO[$1]}-$NUMERO.$REGIAO.run.app"; }
imagem() { echo "$REPO/$1:latest"; }

segredo() {  # cria o segredo ou adiciona uma nova versão
  if gcloud secrets describe "$1" >/dev/null 2>&1; then
    printf '%s' "$2" | gcloud secrets versions add "$1" --data-file=- >/dev/null
  else
    printf '%s' "$2" | gcloud secrets create "$1" --replication-policy=automatic --data-file=- >/dev/null
  fi
  echo "segredo $1 ok"
}

setup() {
  gcloud services enable run.googleapis.com artifactregistry.googleapis.com sqladmin.googleapis.com \
    secretmanager.googleapis.com
  gcloud artifacts repositories describe sd-academico --location "$REGIAO" >/dev/null 2>&1 \
    || gcloud artifacts repositories create sd-academico --repository-format docker --location "$REGIAO"
  gcloud auth configure-docker "$REGIAO-docker.pkg.dev" --quiet

  # Conta própria dos serviços, só com o necessário (a padrão do Compute Engine é Editor do projeto).
  gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 \
    || gcloud iam service-accounts create sd-academico-run --display-name "Cloud Run - sistema academico"
  for papel in roles/cloudsql.client roles/secretmanager.secretAccessor; do
    # Conta recém-criada demora alguns segundos para ser visível no IAM.
    for _ in 1 2 3 4 5 6; do
      gcloud projects add-iam-policy-binding "$PROJETO" --member "serviceAccount:$SA" --role "$papel" \
        --condition None >/dev/null 2>&1 && break
      sleep 5
    done
    echo "papel $papel ok"
  done

  local socket="host=/cloudsql/$CONEXAO_SQL"
  segredo registro-database-url "postgresql://registro_app:$REGISTRO_DB_PASSWORD@localhost/registro_db?$socket"
  segredo matricula-database-url "postgresql://matricula_app:$MATRICULA_DB_PASSWORD@localhost/matricula_db?$socket"
  segredo jwt-secret "$JWT_SECRET"
  segredo app-password "$APP_PASSWORD"
}

build() {
  local comps=("$@"); [ ${#comps[@]} -eq 0 ] && comps=("${TODOS[@]}")
  for c in "${comps[@]}"; do
    docker build -f "${DOCKERFILE[$c]}" -t "$(imagem "${SERVICO[$c]}")" .
    docker push "$(imagem "${SERVICO[$c]}")"
    if [ "$c" = registro ] || [ "$c" = matricula ]; then
      docker build -f "${DOCKERFILE[$c]}" --target migrate -t "$(imagem "${SERVICO[$c]}-migrate")" .
      docker push "$(imagem "${SERVICO[$c]}-migrate")"
    fi
  done
}

job() {  # job <nome> <comp> [comando...]: cria/atualiza um Cloud Run Job com a imagem de migrate
  local nome=$1 c=$2; shift 2
  local args=(--image "$(imagem "${SERVICO[$c]}-migrate")" --region "$REGIAO" --service-account "$SA"
              --set-cloudsql-instances "$CONEXAO_SQL" --set-secrets "DATABASE_URL=$c-database-url:latest"
              --max-retries 0 --task-timeout 300s)
  [ $# -gt 0 ] && args+=(--command "$1" --args "$(IFS=,; echo "${*:2}")")
  if gcloud run jobs describe "$nome" --region "$REGIAO" >/dev/null 2>&1; then
    gcloud run jobs update "$nome" "${args[@]}" --quiet >/dev/null
  else
    gcloud run jobs create "$nome" "${args[@]}" --quiet >/dev/null
  fi
  echo "job $nome ok"
}

config_inicial() {  # flags usadas só na CRIAÇÃO do serviço
  local c=$1
  local comum=(--service-account "$SA" --cpu 1 --memory 512Mi --min-instances 1 --max-instances 2 --cpu-boost
               --allow-unauthenticated)
  case $c in
    registro)
      echo "${comum[@]}" --use-http2 --add-cloudsql-instances "$CONEXAO_SQL" \
        --set-secrets DATABASE_URL=registro-database-url:latest \
        --set-env-vars "LOG_FORMAT=json,DB_POOL_MAX=5,FALHA_SIMULADA=off" ;;
    matricula)
      echo "${comum[@]}" --use-http2 --add-cloudsql-instances "$CONEXAO_SQL" \
        --set-secrets DATABASE_URL=matricula-database-url:latest \
        --set-env-vars "LOG_FORMAT=json,DB_POOL_MAX=5,REGISTRO_GRPC_URL=$(host registro):443,REGISTRO_DEADLINE_MS=2000" ;;
    gateway)
      echo "${comum[@]}" --set-secrets JWT_SECRET=jwt-secret:latest,APP_PASSWORD=app-password:latest \
        --set-env-vars "LOG_FORMAT=json,REGISTRO_GRPC_URL=$(host registro):443,MATRICULA_GRPC_URL=$(host matricula):443,GRPC_DEADLINE_MS=8000" ;;
    frontend)
      echo "${comum[@]}" --set-env-vars "GATEWAY_URL=https://$(host gateway)" ;;
  esac
}

deploy() {
  local comps=("$@"); [ ${#comps[@]} -eq 0 ] && comps=("${TODOS[@]}")
  for c in "${comps[@]}"; do
    if [ "$c" = registro ] || [ "$c" = matricula ]; then
      job "$c-migrate" "$c"
      gcloud run jobs execute "$c-migrate" --region "$REGIAO" --wait
    fi
    local nome=${SERVICO[$c]}
    if gcloud run services describe "$nome" --region "$REGIAO" >/dev/null 2>&1; then
      gcloud run deploy "$nome" --image "$(imagem "$nome")" --region "$REGIAO" --quiet
    else
      # shellcheck disable=SC2046
      gcloud run deploy "$nome" --image "$(imagem "$nome")" --region "$REGIAO" --port "${PORTA[$c]}" \
        $(config_inicial "$c") --quiet
    fi
  done
  status
}

status() {
  gcloud run services list --region "$REGIAO" --format 'table(metadata.name,status.url,status.latestReadyRevisionName)'
  gcloud run jobs list --region "$REGIAO" --format 'table(metadata.name,status.latestCreatedExecution.name,status.latestCreatedExecution.completionTimestamp)'
  echo; echo "Frontend: https://$(host frontend)"
}

case "${1:-}" in
  setup) setup ;;
  build) shift; build "$@" ;;
  deploy) shift; deploy "$@" ;;
  reset)
    job matricula-limpar matricula node dist/limpar.js
    job registro-seed registro node dist/seed.js
    gcloud run jobs execute matricula-limpar --region "$REGIAO" --wait
    gcloud run jobs execute registro-seed --region "$REGIAO" --wait ;;
  status) status ;;
  logs) gcloud run services logs read "${SERVICO[$2]}" --region "$REGIAO" --limit "${3:-30}" ;;
  cair) gcloud run services update registro-service --region "$REGIAO" --scaling 0 ;;
  voltar) gcloud run services update registro-service --region "$REGIAO" --scaling auto ;;
  ligar)
    gcloud sql instances patch "$SQL_INSTANCE" --activation-policy ALWAYS --quiet
    for c in "${TODOS[@]}"; do gcloud run services update "${SERVICO[$c]}" --region "$REGIAO" --min-instances 1 --quiet; done ;;
  desligar)
    for c in "${TODOS[@]}"; do gcloud run services update "${SERVICO[$c]}" --region "$REGIAO" --min-instances 0 --quiet; done
    gcloud sql instances patch "$SQL_INSTANCE" --activation-policy NEVER --quiet ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
