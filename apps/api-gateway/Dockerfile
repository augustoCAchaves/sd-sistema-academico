# syntax=docker/dockerfile:1
# Build context = raiz do monorepo:  docker build -f apps/api-gateway/Dockerfile .

# ---------- Base: pnpm + manifestos (sem código-fonte) ----------
FROM node:24-slim AS base
RUN npm install -g pnpm@12.14.0
WORKDIR /app
# Só os manifestos: enquanto as dependências não mudarem, o install vem do cache de camadas.
COPY --chmod=644 pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs package.json tsconfig.base.json ./
COPY packages/contratos-grpc/package.json packages/contratos-grpc/
COPY apps/api-gateway/package.json apps/api-gateway/

# ---------- Build: devDependencies + TypeScript -> dist/ ----------
FROM base AS build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter @academico/api-gateway...
COPY packages/contratos-grpc packages/contratos-grpc
COPY apps/api-gateway apps/api-gateway
RUN pnpm --filter @academico/api-gateway... build

# ---------- Dependências de produção ----------
FROM base AS prod-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter @academico/api-gateway...

# ---------- Runtime: distroless = só o Node, sem shell, apt ou npm ----------
FROM gcr.io/distroless/nodejs24-debian13:nonroot AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/contratos-grpc/node_modules ./packages/contratos-grpc/node_modules
COPY --from=prod-deps /app/apps/api-gateway/node_modules ./apps/api-gateway/node_modules
COPY --from=build /app/packages/contratos-grpc/package.json ./packages/contratos-grpc/
COPY --from=build /app/packages/contratos-grpc/proto ./packages/contratos-grpc/proto
COPY --from=build /app/packages/contratos-grpc/dist ./packages/contratos-grpc/dist
COPY --from=build /app/apps/api-gateway/package.json ./apps/api-gateway/
COPY --from=build /app/apps/api-gateway/dist ./apps/api-gateway/dist

WORKDIR /app/apps/api-gateway
# A tag :nonroot já roda como usuário sem privilégio (uid 65532); os arquivos são do root, só leitura.
EXPOSE 3000
# O ENTRYPOINT da imagem distroless já é o `node`.
CMD ["dist/main.js"]
