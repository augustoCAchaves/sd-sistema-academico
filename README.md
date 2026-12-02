# Sistema Acadêmico Distribuído

Trabalho Final de **Sistemas Distribuídos** (INF/UFG). Evolui o
[Trabalho 1](https://github.com/augustoCAchaves/sd-matricula-grpc), em que dois
microsserviços gRPC decidiam uma matrícula com dados em memória, para um
sistema completo: **frontend web → API Gateway REST com JWT → microsserviços
gRPC → PostgreSQL**, tudo em containers e implantado em **serviços gerenciados
do Google Cloud** (Cloud Run + Cloud SQL), sem nenhuma VM.

**No ar:** https://frontend-279015981616.us-central1.run.app (login `2021001`, senha `sd2026`).
A versão do Trabalho 2, com uma VM por serviço, está na tag
[`v2-entrega-t2`](https://github.com/augustoCAchaves/sd-sistema-academico/tree/v2-entrega-t2).

**Domínio:** dia de matrícula. Muitos alunos disputam as mesmas vagas ao mesmo
tempo. O aluno escolhe uma turma, e o sistema verifica pré-requisitos, reserva
a vaga de forma atômica e grava o resultado, deferido ou indeferido.

![Arquitetura](docs/arquitetura.png)

---

## 1. Arquitetura

```
 Navegador
   │  HTTP  (mesma origem, sem CORS)
   ▼
 frontend (nginx :8080) ── serve o build do Vue e faz proxy de /api ──┐
                                                                      │ REST/JSON + Authorization: Bearer
                                                                      ▼
 api-gateway (NestJS :3000)   Middleware (correlation id) → Guard JWT (401) → ValidationPipe (400)
   │                          → Controller → DTO→Protobuf → cliente gRPC com deadline → ExceptionFilter (gRPC→HTTP)
   ├──gRPC──▶ registro-service  :50052  turmas, vagas, pré-requisitos, alunos ──▶ PostgreSQL registro_db
   └──gRPC──▶ matricula-service :50051  solicitações de matrícula              ──▶ PostgreSQL matricula_db
                    │
                    └──gRPC──▶ registro-service  (VerificarPreRequisitos, ReservarVaga, LiberarVaga)
```

| Componente | Tecnologia | Porta | Responsabilidade |
|---|---|---|---|
| `apps/frontend` | Vue 3 + Vite + TS, servido por nginx | 8080 (publicada) | Telas de login, turmas (com os pré-requisitos marcados como cumpridos ou pendentes), minhas matrículas e meu histórico. Fala **só** com o gateway |
| `apps/api-gateway` | NestJS 12 (REST) | 3000 (publicada) | Ponto único de entrada: autentica (JWT), valida, traduz JSON ↔ Protobuf, orquestra e mapeia erros |
| `services/registro-service` | NestJS + gRPC + Prisma | 50052 (interna) | Turmas, vagas (reserva atômica), pré-requisitos, histórico e alunos |
| `services/matricula-service` | NestJS + gRPC + Prisma | 50051 (interna) | Decide e grava matrículas; é servidor do gateway e cliente do registro |
| `packages/contratos-grpc` | `.proto` + `@grpc/proto-loader` | — | Fonte única dos contratos e cliente gRPC compartilhado |
| `postgres-registro` / `postgres-matricula` | PostgreSQL 17 | 5432 / 5433 (só `127.0.0.1`) | **Um banco por serviço**, sem chave estrangeira entre eles. No GCP, os dois bancos ficam numa instância do **Cloud SQL** |
| `registro-migrate` / `matricula-migrate` | imagem `migrate` de cada serviço | — | Aplicam as migrations e terminam antes de o serviço subir. No GCP, são **Cloud Run Jobs** |

### Jornada de uma matrícula

```
Frontend ──POST /api/v1/matriculas {codigo_turma} + JWT + Idempotency-Key──▶ Gateway
Gateway  (Guard valida o JWT → Pipe valida o corpo → aluno vem do token, não do corpo)
Gateway  ──SolicitarMatricula(aluno, turma, request_id)─────────────────────▶ matricula-service
matricula-service: request_id já visto? → devolve a mesma resposta (idempotência)
matricula-service ──VerificarPreRequisitos──▶ registro-service ──SELECT──▶ registro_db
matricula-service ──ReservarVaga───────────▶ registro-service ──UPDATE ... WHERE vagas_ocupadas < vagas_totais──▶ registro_db
matricula-service ──INSERT matricula (DEFERIDA | INDEFERIDA_*)──▶ matricula_db
                  (falhou ao gravar depois de reservar? → LiberarVaga: compensação)
Gateway  ◀── SolicitarMatriculaResponse ── matricula-service
Frontend ◀── 201 Created {protocolo, status, mensagem, pendencias} ── Gateway
```

Toda requisição recebe um **correlation id** (`x-correlation-id`), que o
gateway propaga na metadata gRPC. O mesmo id aparece nos logs dos três
componentes:

```
[gateway] --> POST /api/v1/matriculas cid=demo-readme
[gateway]     gRPC --> matricula.SolicitarMatricula cid=demo-readme
[matricula] --> SolicitarMatricula cid=demo-readme {"matricula_aluno":"2021001","codigo_turma":"SD-2026-1","request_id":"740d6979-..."}
[registro] --> VerificarPreRequisitos cid=demo-readme {"matricula_aluno":"2021001","codigo_turma":"SD-2026-1"}
[registro] <== VerificarPreRequisitos cid=demo-readme OK 8ms {"atendido":true,"disciplinas_pendentes":[]}
[registro] --> ReservarVaga cid=demo-readme {"codigo_turma":"SD-2026-1"}
[registro] <== ReservarVaga cid=demo-readme OK 8ms {"reservada":true,"vagas_disponiveis":27}
[matricula] <== SolicitarMatricula cid=demo-readme OK 34ms {"protocolo":"5bbe8151-...","status":"DEFERIDA",...}
[gateway]     gRPC <== matricula.SolicitarMatricula cid=demo-readme OK
[gateway] <== 201 POST /api/v1/matriculas cid=demo-readme 45ms
```

---

## 2. Contratos gRPC

Os arquivos ficam em [`packages/contratos-grpc/proto/`](packages/contratos-grpc/proto/).
Eles evoluem os contratos do T1 **só acrescentando** RPCs e campos, sem nunca
reaproveitar números. Um cliente do T1 continuaria funcionando. Cada acréscimo
está marcado com `// T2` no `.proto`.

| Contrato | Do T1 (inalterado) | Acrescentado no T2 |
|---|---|---|
| `registro.proto` | `ConsultarVagas`, `VerificarPreRequisitos` | `ListarTurmas`, `ReservarVaga`, `LiberarVaga`, `ConsultarAluno`; campo `pre_requisitos = 6`; depois, `aprovadas = 3` no `ConsultarAlunoResponse` (mensagem nova `Disciplina`) |
| `matricula.proto` | `SolicitarMatricula`, enum `StatusMatricula` | `ListarMatriculas`; campos `request_id = 3` (idempotência), `codigo_turma = 5`, `solicitada_em = 6` |

Os contratos são carregados **em runtime** pelo `@grpc/proto-loader`
(`keepCase`, `enums: String`, `defaults`). As interfaces TypeScript que
espelham cada mensagem estão em `packages/contratos-grpc/src/`.

---

## 3. API REST (gateway)

Base: `/api/v1`. Todas as rotas, exceto as marcadas como públicas, exigem
`Authorization: Bearer <token>`.

| Método e rota | Auth | Delegação gRPC | Sucesso | Erros |
|---|---|---|---|---|
| `POST /auth/login` | pública | `registro.ConsultarAluno` | 200 + token | 400, 401 |
| `GET /turmas` | JWT | `registro.ListarTurmas` | 200 | 401, 503/504 |
| `GET /turmas/:codigo` | JWT | `registro.ConsultarVagas` | 200 | 400, 401, 404 |
| `POST /matriculas` | JWT | `matricula.SolicitarMatricula` | **201** | 400, 401, 404, 409, 503/504 |
| `GET /matriculas` | JWT | `matricula.ListarMatriculas` (do aluno do token) | 200 | 401 |
| `GET /historico` | JWT | `registro.ConsultarAluno` (disciplinas aprovadas do aluno do token) | 200 | 401 |
| `GET /health` | pública | — | 200 | — |

- `POST /matriculas` recebe só `{"codigo_turma": "SD-2026-1"}`. **O aluno vem
  do `sub` do JWT**, e o cliente não escolhe em nome de quem age.
- O header opcional `Idempotency-Key` (UUID) vira o `request_id` do pedido.
  Repetir o pedido com a mesma chave devolve o mesmo protocolo, sem duplicar a
  matrícula nem consumir outra vaga. O frontend gera uma chave por clique e a
  reaproveita no botão "Tentar de novo".
- Uma matrícula **indeferida também é 201**: a solicitação foi criada e
  gravada, só que com o status `INDEFERIDA_*`.

**Mapeamento de erros** (`ExceptionFilter` global, como no slide 36):

| gRPC | HTTP | Exemplo |
|---|---|---|
| `INVALID_ARGUMENT` | 400 | código de turma mal formado |
| — (Guard) | 401 | sem token, token inválido ou expirado |
| `NOT_FOUND` | 404 | turma inexistente |
| `ALREADY_EXISTS` / `FAILED_PRECONDITION` / `ABORTED` | 409 | aluno já matriculado na turma |
| `UNAVAILABLE` | 503 | registro-service ou banco fora do ar |
| `DEADLINE_EXCEEDED` | 504 | serviço não respondeu no prazo |
| outros | 500 | — |

Todo erro tem o mesmo formato:

```json
{
  "status": 400,
  "erro": "BAD_REQUEST",
  "mensagem": "Dados inválidos.",
  "detalhes": ["codigo_turma é obrigatório"],
  "correlation_id": "08a4c299"
}
```

Respostas 5xx não expõem detalhes internos, como IPs, portas ou mensagens do
grpc-js. Esses detalhes ficam só no log, ligados pelo `correlation_id`.

---

## 4. Como rodar

**Pré-requisitos:** Docker com Compose v2. Para os scripts auxiliares, também
`jq` e `curl`. Para desenvolver fora do container, Node 24 e pnpm
(`corepack enable`).

```bash
cp .env.example .env
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env   # o compose recusa subir sem JWT_SECRET

docker compose up -d --build     # 2 bancos, migrations, 2 serviços gRPC, gateway e frontend
docker compose ps -a             # 6 containers "Up" (bancos "healthy") e os 2 *-migrate "Exited (0)"
scripts/reset-demo.sh            # seed do registro + limpeza das matrículas
```

Abra **http://localhost:8080** e entre com a matrícula `2021001` e a senha
`sd2026`, que é o `APP_PASSWORD` do `.env`.

As migrations do Prisma (`prisma migrate deploy`) rodam nos serviços
`registro-migrate` e `matricula-migrate`, que terminam antes de cada serviço
subir (`depends_on: service_completed_successfully`). O seed é separado, para
poder voltar ao estado inicial antes de cada demo.

**Frontend em modo dev** (hot reload, com o resto do sistema no compose):

```bash
pnpm install
pnpm dev:frontend                # http://localhost:5173, o Vite faz proxy de /api para localhost:3000
```

---

## 5. Dados e cenários

O seed (`services/registro-service/src/seed.ts`) recria os dados do T1 e
acrescenta uma turma quase lotada:

| Turma | Disciplina | Vagas (ocupadas/totais) | Pré-requisitos |
|---|---|---|---|
| `SD-2026-1` | Sistemas Distribuídos | 12/40 | `REDES-1`, `PROG-2` |
| `BD-2026-1` | Banco de Dados II | 30/30 (lotada) | `BD-1` |
| `REDES-2026-1` | Redes de Computadores | 20/45 | — |
| `SO-2026-1` | Sistemas Operacionais | 29/30 (última vaga) | `PROG-1` |

| Aluno | Nome | Aprovado em |
|---|---|---|
| `2021001` | Ana Souza | `REDES-1`, `PROG-1`, `PROG-2`, `BD-1` |
| `2021002` | Bruno Lima | `PROG-1`, `PROG-2` |
| `2021003` | Carla Dias | `PROG-1` |
| `2021004`–`2021013` | alunos de carga | `PROG-1` |

| Cenário | Resultado |
|---|---|
| `2021001` em `SD-2026-1` | **201 DEFERIDA**, e a vaga ocupada sobe para 13 |
| `2021001` em `SD-2026-1` de novo | **409**, aluno já matriculado |
| `2021002` em `SD-2026-1` | **201 INDEFERIDA_PRE_REQUISITO**, pendência `REDES-1` |
| `2021001` em `BD-2026-1` | **201 INDEFERIDA_SEM_VAGA** |
| Turma `XYZ-2026-1` | **404** |

---

## 6. Ferramentas de teste e demonstração

| Ferramenta | Para quê |
|---|---|
| `scripts/reset-demo.sh` | Volta os dois bancos ao estado inicial (`pnpm reset-demo`) |
| `scripts/demo-curl.sh [URL]` | Bateria de 16 passos com status esperado: 401, 401, 401, 200, 200, 400, 400, 401, 201, 201, 409, 201, 201, 404, 200 e, por fim, o registro parado (503/504). Sem URL, roda local e reseta os bancos |
| `postman/sd-sistema-academico.postman_collection.json` | A mesma bateria no Postman, mais o histórico, com testes por requisição. Roda também via Newman: `newman run postman/*.json` |
| `scripts/concorrencia.sh [URL]` | 10 alunos disputam ao mesmo tempo a **última vaga** da `SO-2026-1`: exatamente 1 DEFERIDA, 9 INDEFERIDA_SEM_VAGA, turma em 30/30 |
| `scripts/db.sh [registro\|matricula]` | Os SELECTs da demo (vagas por turma, matrículas gravadas) nos bancos locais. No GCP, use o **Cloud SQL Studio** no Console |
| `scripts/grpc.sh <registro\|matricula> <Metodo> [json]` | Chama os serviços gRPC **por dentro** da rede do compose (grpcurl em container), sem passar pelo gateway |
| `pnpm db:psql:registro` / `pnpm db:psql:matricula` | `psql` dentro de cada banco |

**Ver a persistência no banco.** Use `scripts/db.sh` ou um cliente SQL. As
portas dos bancos são publicadas só em `127.0.0.1`, para inspeção: `5432` para
o `registro_db` e `5433` para o `matricula_db`, com usuário e senha do `.env`.
Exemplo:

```sql
-- registro_db: a vaga ocupada incrementou
SELECT codigo, vagas_ocupadas, vagas_totais FROM turmas ORDER BY codigo;
-- matricula_db: deferidas e indeferidas gravadas
SELECT protocolo, matricula_aluno, codigo_turma, status, pendencias, solicitada_em FROM matriculas ORDER BY solicitada_em;
```

Os dados ficam em volumes nomeados (`pgdata-registro` e `pgdata-matricula`) e
sobrevivem a `docker compose restart` e a `docker compose down`. Só
`docker compose down -v` apaga esses volumes.

---

## 7. Conceitos de Sistemas Distribuídos aplicados

- **REST na borda, gRPC por dentro.** O navegador fala JSON legível. Entre os
  serviços, o contrato é tipado (`.proto`), a serialização é binária e a
  conexão HTTP/2 é persistente.
- **Banco por serviço.** `registro_db` e `matricula_db` são instâncias
  separadas. O `matricula-service` nunca lê as tabelas do registro, e pergunta
  via gRPC. Não existe FK entre os bancos, e a consistência entre eles é
  responsabilidade da aplicação.
- **Concorrência e reserva atômica.** A vaga é reservada com um único
  `UPDATE turmas SET vagas_ocupadas = vagas_ocupadas + 1 WHERE codigo = $1 AND vagas_ocupadas < vagas_totais RETURNING ...`.
  Ler, checar e depois escrever criaria uma condição de corrida pela última
  vaga. Um `CHECK` no banco garante `vagas_ocupadas <= vagas_totais`.
- **Idempotência.** O `request_id` é `UNIQUE` em `matricula_db`. Repetir o
  pedido, seja por clique duplo, retry ou timeout no meio do caminho, devolve
  a resposta original. Um índice único parcial (`WHERE status = 'DEFERIDA'`)
  garante no máximo uma matrícula deferida por aluno e turma, mesmo com pedidos
  simultâneos.
- **Compensação (falha parcial).** Se a vaga foi reservada no registro, mas a
  gravação da matrícula falhar, o `matricula-service` chama `LiberarVaga`. É
  uma transação distribuída simplificada, no estilo saga.
- **Deadline em toda chamada.** São 2 s de matrícula para registro e 8 s do
  gateway para os serviços. Um serviço lento ou parado vira **503/504** em
  segundos, em vez de travar o gateway. O nginx do frontend também tem prazo
  de conexão (3 s) com o gateway.
- **Rastreamento.** O correlation id é gerado no gateway (ou aceito do
  cliente) e propagado na metadata gRPC até o último serviço.
- **Configuração por ambiente.** Nenhum endereço é fixo no código. No compose,
  os serviços se acham pelo nome (`registro-service:50052`). No Cloud Run, pela
  URL HTTPS do outro serviço (`registro-service-….run.app:443`), configurada como
  variável de ambiente no painel.

### Tolerância a falhas

| Mecanismo | Onde | O que garante |
|---|---|---|
| **Retry automático** com backoff exponencial (até 3 tentativas, 100 ms → 200 ms) | `retryPolicy` nativa do gRPC no [`ClienteGrpc`](packages/contratos-grpc/src/grpc-client.ts) | Uma falha transitória (`UNAVAILABLE`, como uma instância reiniciando) não chega ao usuário |
| Retry **só em métodos idempotentes** (`METODOS_COM_RETRY`) | idem | Leituras e `SolicitarMatricula` (idempotente pelo `request_id`) podem ser repetidas. `ReservarVaga` e `LiberarVaga` **não**: repetir depois de uma resposta perdida ocuparia duas vagas |
| **Deadline** em toda chamada | gateway (8 s) e matrícula → registro (2 s) | Serviço lento ou parado vira 503/504, sem travar quem chama. As tentativas de retry cabem na mesma deadline |
| **Queda tratada** | `ExceptionFilter` do gateway | `UNAVAILABLE` → **503** com mensagem amigável, em menos de 1 s |
| **Degradação graciosa** | arquitetura | Com o registro fora do ar, "Minhas matrículas" (que só depende do matricula-service) continua respondendo 200 |
| **Compensação** | matricula-service | Se gravar a matrícula falhar depois de reservar a vaga, `LiberarVaga` devolve a vaga |
| **Plataforma** | Cloud Run / Cloud SQL | Container que cai é reiniciado; escala de 1 a 2 instâncias; backup diário do banco |

O servidor registra o número da tentativa (`tentativa=2`), lido do metadata
`grpc-previous-rpc-attempts` que o grpc-js envia nos retries. Para demonstrar,
a variável `FALHA_SIMULADA` do registro-service, editável no painel do Cloud Run, aceita:

- `transitoria`: a 1ª tentativa de cada método com retry falha com `UNAVAILABLE`, e a 2ª passa. O usuário não vê erro nenhum, e o Cloud Logging mostra as duas tentativas com o mesmo `cid`.
- `total`: todo método falha.
- `off`: comportamento normal.

A queda real é feita com `scripts/gcp.sh cair`, que aplica `--scaling 0` e desativa o
serviço. O Cloud Run passa a responder `UNAVAILABLE`, e `scripts/gcp.sh voltar` religa o serviço em cerca de 7 s.

---

## 8. Configuração

Localmente, todas as variáveis vêm do `.env`, que o compose lê da raiz. O
arquivo `.env.example` é o modelo versionado. No Cloud Run, as mesmas
variáveis ficam na aba **Variáveis e secrets** de cada serviço, e os valores
sensíveis são referências ao Secret Manager (seção 9).

| Variável | Default | Uso |
|---|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` | `academico` | Credenciais dos dois bancos |
| `JWT_SECRET` | **obrigatória** | Segredo HS256 do gateway. Sem ela, o compose não sobe |
| `APP_PASSWORD` | `sd2026` | Senha única de laboratório para o login |
| `REGISTRO_GRPC_URL` | `registro-service:50052` | Onde o gateway e o matricula-service acham o registro |
| `MATRICULA_GRPC_URL` | `matricula-service:50051` | Onde o gateway acha o matricula-service |
| `GATEWAY_URL` | `http://api-gateway:3000` | Para onde o nginx do frontend encaminha `/api` (no Cloud Run, `https://api-gateway-….run.app`) |
| `FALHA_SIMULADA` | `off` | Demonstração de tolerância a falhas no registro: `off`, `transitoria` ou `total` |
| `LOG_FORMAT` | texto | `json` gera logs estruturados para o Cloud Logging (`severity`, `servico`, `cid`, `tentativa`) |

Dentro dos containers também existem `PORT` (o Cloud Run injeta essa variável), `GRPC_DEADLINE_MS` (gateway, 8000),
`REGISTRO_DEADLINE_MS` (matrícula, 2000), `JWT_EXPIRES_IN` (gateway, 3600 s; 28800 no GCP) e
`DB_POOL_MAX` (conexões por instância, 5).

---

## 9. Deploy no Google Cloud (serviços gerenciados)

Nenhum componente roda em VM: o Compute Engine do projeto está vazio
(`gcloud compute instances list` → `Listed 0 items`). Região `us-central1`.

| Serviço gerenciado | Uso |
|---|---|
| **Cloud Run** | Os 4 componentes, cada um como um serviço com URL HTTPS pública, de 1 a 2 instâncias |
| **Cloud Run Jobs** | `registro-migrate` e `matricula-migrate` (migrations), `registro-seed` e `matricula-limpar` (reset da demo) |
| **Cloud SQL** | PostgreSQL 17 (`academico-pg`, `db-f1-micro`), com `registro_db` e `matricula_db`. Cada serviço tem um usuário que é dono do próprio banco e não consegue conectar no outro |
| **Artifact Registry** | Repositório `sd-academico` com as 6 imagens (4 de runtime e 2 de migrate) |
| **Secret Manager** | `jwt-secret`, `app-password`, `registro-database-url`, `matricula-database-url` |
| **Cloud Logging** | Logs JSON dos serviços. O filtro `jsonPayload.cid="<id>"` mostra uma requisição atravessando gateway, matrícula e registro |
| **IAM** | Service account `sd-academico-run`, só com `cloudsql.client` e `secretmanager.secretAccessor` |

| Serviço | URL pública (HTTPS) | Protocolo | Como verificar |
|---|---|---|---|
| frontend | https://frontend-279015981616.us-central1.run.app | HTTPS (página + proxy `/api`) | Abrir no navegador |
| api-gateway | https://api-gateway-279015981616.us-central1.run.app | REST/JSON | `curl …/api/v1/health` → 200; `…/api/v1/turmas` sem token → 401 |
| matricula-service | https://matricula-service-279015981616.us-central1.run.app | gRPC (HTTP/2, TLS :443) | `grpcurl -import-path packages/contratos-grpc/proto -proto matricula.proto -d '{"matricula_aluno":"2021001"}' matricula-service-279015981616.us-central1.run.app:443 matricula.MatriculaService/ListarMatriculas` |
| registro-service | https://registro-service-279015981616.us-central1.run.app | gRPC (HTTP/2, TLS :443) | `grpcurl -import-path packages/contratos-grpc/proto -proto registro.proto registro-service-279015981616.us-central1.run.app:443 registro.RegistroAcademicoService/ListarTurmas` |

```
 navegador ──HTTPS──▶ frontend (Cloud Run, nginx) ──HTTPS /api──▶ api-gateway (Cloud Run)
                                          ├──gRPC/TLS :443──▶ registro-service  (Cloud Run) ──socket /cloudsql──▶ Cloud SQL registro_db
                                          └──gRPC/TLS :443──▶ matricula-service (Cloud Run) ──socket /cloudsql──▶ Cloud SQL matricula_db
                                                                   └──gRPC/TLS :443──▶ registro-service
```

- **HTTPS e gRPC no Cloud Run.** O Google termina o TLS na borda e entrega a
  requisição ao container em HTTP/2 sem TLS (`--use-http2` nos dois serviços
  gRPC). Por isso o cliente gRPC usa TLS quando o alvo termina em `:443`, e
  texto puro no compose.
- **Banco sem IP liberado.** Os serviços falam com o Cloud SQL por um socket
  Unix (`--add-cloudsql-instances`), autenticados pela service account. A
  `DATABASE_URL` fica no formato `postgresql://USER:SENHA@localhost/DB?host=/cloudsql/PROJETO:REGIAO:INSTANCIA`.
- **Uma instância sempre quente** (`--min-instances 1`, `--cpu-boost`). Sem isso, o cold start do
  NestJS + Prisma passaria do prazo de 2 s entre matrícula e registro.

### Passo a passo

Pré-requisitos: `gcloud auth login`, Docker e um `.env.cloudrun` (não versionado) com
`GCP_PROJECT`, `GCP_REGION`, `SQL_INSTANCE`, `SQL_ROOT_PASSWORD`, `REGISTRO_DB_PASSWORD`,
`MATRICULA_DB_PASSWORD`, `JWT_SECRET` e `APP_PASSWORD`.

```bash
# 1. Cloud SQL (uma vez; leva ~10 min)
gcloud sql instances create academico-pg --database-version=POSTGRES_17 --edition=enterprise \
  --tier=db-f1-micro --region=us-central1 --root-password="$SQL_ROOT_PASSWORD"
# bancos e usuários (via Cloud SQL Auth Proxy ou Cloud SQL Studio):
#   CREATE ROLE registro_app LOGIN PASSWORD '...';   CREATE DATABASE registro_db OWNER registro_app;
#   CREATE ROLE matricula_app LOGIN PASSWORD '...';  CREATE DATABASE matricula_db OWNER matricula_app;
#   REVOKE CONNECT ON DATABASE registro_db FROM PUBLIC;  REVOKE CONNECT ON DATABASE matricula_db FROM PUBLIC;

scripts/gcp.sh setup     # APIs, Artifact Registry, service account e segredos
scripts/gcp.sh build     # docker build + push das 6 imagens
scripts/gcp.sh deploy    # Jobs de migrate + os 4 serviços no Cloud Run
scripts/gcp.sh reset     # seed do registro_db e limpeza do matricula_db (Cloud Run Jobs)
scripts/gcp.sh status    # serviços, URLs e jobs
```

A mesma bateria local roda contra a nuvem:

```bash
scripts/demo-curl.sh https://frontend-279015981616.us-central1.run.app        # 15 passos
scripts/concorrencia.sh https://frontend-279015981616.us-central1.run.app     # 1 DEFERIDA, 9 SEM_VAGA
```

| Comando | Para quê |
|---|---|
| `scripts/gcp.sh deploy gateway` | Redeploy de um componente. Depois da criação, só troca a imagem e mantém o que foi editado no painel |
| `scripts/gcp.sh logs <registro\|matricula\|gateway\|frontend>` | Últimas linhas de log (o Logs Explorer do Console mostra o mesmo, com filtros) |
| `scripts/gcp.sh cair` / `voltar` | Desativa e reativa o registro-service (`--scaling 0` / `auto`) para mostrar o 503 e a degradação graciosa |
| `scripts/gcp.sh desligar` / `ligar` | Zera as instâncias e para o Cloud SQL, ou religa tudo. Os dados ficam no Cloud SQL |

**Configuração pelo painel:** depois da criação, as variáveis (`FALHA_SIMULADA`,
`JWT_EXPIRES_IN`, deadlines, URLs) são alteradas em **Cloud Run → serviço →
Editar e implantar nova revisão → Variáveis e secrets**. Cada alteração cria uma nova
revisão, o que leva cerca de 20 s, sem derrubar a anterior até a nova ficar pronta.

---

## 10. Erros comuns

| Sintoma | Causa | Ação |
|---|---|---|
| `defina JWT_SECRET no .env` ao subir | `.env` ausente ou sem segredo | `cp .env.example .env` e gere um `JWT_SECRET` (seção 4) |
| `port is already allocated` (3000, 8080, 5432, 5433) | Container ou processo antigo segurando a porta | `docker ps` e `ss -ltnp \| grep :3000` |
| Login correto devolve 401 | Banco sem seed, então o aluno não existe | `scripts/reset-demo.sh` |
| Todos os tokens viraram 401 | `JWT_SECRET` mudou e o gateway foi recriado | Entre de novo |
| Registro parado devolve **504**, e não 503 | No compose local, o container parado sai do DNS do Docker e a chamada espera a deadline. No Cloud Run, o serviço desativado responde `UNAVAILABLE` na hora: 503 | Esperado. Os dois códigos significam "serviço interno fora do ar, sem travar" |
| Login dá 503 com o registro fora do ar | O login consulta o aluno no registro-service | Esperado. Faça o login antes de derrubar o serviço |
| 404 do Google pelo proxy do frontend | O nginx enviou o `Host` do frontend, e o Cloud Run roteia pelo `Host` | O template usa `proxy_set_header Host $proxy_host` e `proxy_ssl_server_name on` |
| `Permission denied` em `pnpm-workspace.yaml` no build | O pnpm grava o arquivo com permissão 600, e a imagem roda sem root | Os Dockerfiles usam `COPY --chmod=644` |
| Frontend mostra "Falha HTTP 502/504 antes de chegar ao gateway" | O nginx não alcançou o gateway | `docker compose ps api-gateway` e `docker compose logs api-gateway` |
| Primeira requisição lenta ou 504 no Cloud Run | Cold start: nenhuma instância quente | `scripts/gcp.sh ligar` (`--min-instances 1`) e uma requisição de aquecimento |

---

## 11. Decisões técnicas

- **TypeScript em todo o projeto (NestJS + Vue)** no lugar do Java do T1. O
  `.proto` é o contrato, e por isso os serviços podem trocar de linguagem sem
  que o outro lado mude: é o papel do middleware de mascarar a
  heterogeneidade.
- **NestJS no gateway**, porque cada requisito tem uma peça pronta: `Guard`
  (401), `ValidationPipe` com `class-validator` (400), `ExceptionFilter`
  (gRPC → HTTP) e middleware (correlation id). A ordem do Nest é Middleware →
  Guard → Pipe → Controller, então **autenticação vem antes da validação**:
  o mesmo corpo inválido devolve 401 sem token e 400 com token.
- **`@grpc/proto-loader` em runtime** em vez de geração de código. Não há
  passo de codegen no build, e as interfaces TS escritas à mão espelham o
  `.proto`.
- **Um canal gRPC por destino, reutilizado.** O canal re-resolve o DNS a cada
  2 s, para reconectar rápido quando um container volta com outro IP.
- **Prisma 7** com `@prisma/adapter-pg`, para schema, migrations e client
  tipado. As regras que o Prisma não expressa ficam em SQL na migration: o
  `CHECK` de vagas e o índice único parcial.
- **Login de laboratório**, como na referência do professor: o usuário é a
  matrícula de um aluno do seed e a senha é única (`APP_PASSWORD`). O token
  HS256 leva `sub` = matrícula e expira em 1 h.
- **Frontend servido por nginx com proxy de `/api`.** O navegador só conhece
  uma origem, então não há CORS e a URL do gateway não fica embutida no build
  do Vite. O `resolver` do nginx re-resolve o nome do gateway, e um gateway
  recriado não quebra o proxy.
- **Dockerfiles multi-stage**, com o build context na raiz do monorepo.
  Os estágios de build e de dependências de produção usam `node:24-slim`, e o
  runtime é **distroless** (`gcr.io/distroless/nodejs24`): sem shell, sem
  gerenciador de pacotes e sem root. O frontend usa `nginx-unprivileged`.
  O CLI do Prisma (com o binário nativo do schema engine) fica numa imagem
  separada, `--target migrate`, usada só pelos Jobs. O container que atende
  requisições não carrega ferramentas de administração do banco.

  | Imagem | T2 | Final |
  |---|---|---|
  | registro-service / matricula-service | 1,48 GB | ~390 MB |
  | api-gateway | 954 MB | 290 MB |
  | frontend | 93 MB | 90 MB |
- **Migrations como Cloud Run Jobs**, fora da inicialização do serviço. Isso não
  atrasa o cold start e evita que várias instâncias migrem ao mesmo tempo.
- **TLS gerenciado pelo Cloud Run** na borda e entre os serviços (`*.run.app:443`).
  No compose local, a comunicação continua em texto puro.

### Limitações conhecidas / próximos passos

- Login sem tabela de usuários: o próximo passo é guardar o hash de senha no
  `registro_db` e criar o RPC `AutenticarAluno`.
- As URLs dos serviços gRPC são públicas e não exigem autenticação. O próximo passo
  é `--no-allow-unauthenticated` com o papel `roles/run.invoker` só para as service
  accounts do gateway e do matrícula, que enviariam um ID token do Google no
  metadata gRPC.
- A compensação é síncrona e best-effort. Se o próprio `LiberarVaga` falhar, a
  vaga fica presa até uma correção manual, e isso é registrado no log. Uma
  fila de mensagens resolveria essa limitação, assim como a lista de espera
  num pico de pedidos, e é candidata à 3ª entrega.

---

## Estrutura

```
packages/contratos-grpc/     # .proto (fonte única dos contratos) + cliente gRPC compartilhado
services/registro-service/   # turmas, vagas, pré-requisitos, alunos (Prisma → registro_db)
services/matricula-service/  # solicitação e registro de matrículas (Prisma → matricula_db)
apps/api-gateway/            # REST: JWT, validação, tradução JSON ↔ Protobuf, erros gRPC → HTTP
apps/frontend/               # Vue 3 + Vite, servido por nginx com proxy de /api
scripts/                     # deploy no GCP (gcp.sh), reset da demo, bateria curl, concorrência, consultas, grpcurl
postman/                     # coleção da bateria da demo
docs/                        # imagem da arquitetura e relatório técnico
docker-compose.yml           # sobe tudo localmente
```

**Autores:** Augusto César Arantes Chaves e Bruno Bezerra Carvalho.
