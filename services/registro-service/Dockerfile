# syntax=docker/dockerfile:1
# Build context = raiz do monorepo. Dois alvos:
#   docker build -f services/registro-service/Dockerfile .                   -> runtime (serviço gRPC)
#   docker build -f services/registro-service/Dockerfile --target migrate .  -> migrations e seed (Cloud Run Jobs)

# ---------- Base: pnpm + manifestos (sem código-fonte) ----------
FROM node:24-slim AS base
# openssl: o Prisma detecta a versão da libssl ao baixar o schema engine (usado só pelo migrate).
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.14.0
WORKDIR /app
# Só os manifestos: enquanto as dependências não mudarem, o install vem do cache de camadas.
COPY --chmod=644 pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs package.json tsconfig.base.json ./
COPY packages/contratos-grpc/package.json packages/contratos-grpc/
COPY services/registro-service/package.json services/registro-service/

# ---------- Build: devDependencies + TypeScript -> dist/ ----------
FROM base AS build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter @academico/registro-service...
COPY packages/contratos-grpc packages/contratos-grpc
COPY services/registro-service services/registro-service
RUN pnpm --filter @academico/registro-service... build

# ---------- Migrate: tem o CLI do Prisma; roda como Cloud Run Job, nunca atende requisições ----------
FROM build AS migrate
ENV PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app/services/registro-service
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ---------- Dependências de produção (sem Prisma CLI, TypeScript, Nest CLI) ----------
FROM base AS prod-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter @academico/registro-service...

# ---------- Runtime (alvo padrão): distroless = só o Node, sem shell, apt ou npm ----------
FROM gcr.io/distroless/nodejs24-debian13:nonroot AS runtime
ENV NODE_ENV=production \
    PORT=50052
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/contratos-grpc/node_modules ./packages/contratos-grpc/node_modules
COPY --from=prod-deps /app/services/registro-service/node_modules ./services/registro-service/node_modules
COPY --from=build /app/packages/contratos-grpc/package.json ./packages/contratos-grpc/
COPY --from=build /app/packages/contratos-grpc/proto ./packages/contratos-grpc/proto
COPY --from=build /app/packages/contratos-grpc/dist ./packages/contratos-grpc/dist
COPY --from=build /app/services/registro-service/package.json ./services/registro-service/
COPY --from=build /app/services/registro-service/dist ./services/registro-service/dist

WORKDIR /app/services/registro-service
# A tag :nonroot já roda como usuário sem privilégio (uid 65532); os arquivos são do root, só leitura.
EXPOSE 50052
# O ENTRYPOINT da imagem distroless já é o `node`.
CMD ["dist/main.js"]
