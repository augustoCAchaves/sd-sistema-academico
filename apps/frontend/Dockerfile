# syntax=docker/dockerfile:1
# Build context = raiz do monorepo:  docker build -f apps/frontend/Dockerfile .

# ---------- Build: Vite gera os arquivos estáticos em dist/ ----------
FROM node:24-slim AS build
RUN npm install -g pnpm@12.14.0
WORKDIR /app
COPY --chmod=644 pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs package.json tsconfig.base.json ./
COPY apps/frontend/package.json apps/frontend/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter @academico/frontend
COPY apps/frontend apps/frontend
RUN pnpm --filter @academico/frontend build

# ---------- Runtime: nginx sem root (ouve em porta alta, não precisa de privilégio) ----------
FROM nginxinc/nginx-unprivileged:1.30-alpine AS runtime
# PORT: o Cloud Run injeta 8080. GATEWAY_URL: endereço completo do gateway (http ou https).
ENV PORT=8080 \
    GATEWAY_URL=http://api-gateway:3000 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY apps/frontend/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/frontend/dist /usr/share/nginx/html
EXPOSE 8080
