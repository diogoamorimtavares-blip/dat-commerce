# syntax=docker/dockerfile:1.7
# DAT Commerce (Medusa v2) production image. Server and worker run the same image.
FROM node:22-bookworm-slim AS base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 MEDUSA_DISABLE_TELEMETRY=1
WORKDIR /app

# ---- build: full deps, compile backend + admin ----
FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then npm ci --include=dev --legacy-peer-deps; else npm install --include=dev --legacy-peer-deps; fi
COPY . .
# medusa build -> .medusa/server (compiled backend, package.json, admin in public/admin)
RUN npm run build

# ---- prod deps: install runtime deps next to the built server ----
FROM build AS proddeps
WORKDIR /app/.medusa/server
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then npm ci --omit=dev --legacy-peer-deps; else npm install --omit=dev --legacy-peer-deps; fi

# ---- runtime ----
FROM base AS runtime
ARG GIT_SHA=unknown
ENV GIT_SHA=${GIT_SHA} PORT=9000
COPY --from=proddeps --chown=node:node /app/.medusa/server /app/.medusa/server
# seed/ is compiled into .medusa/server by `medusa build`: docker compose run --rm migrate npx medusa exec ./seed/ritora.js
WORKDIR /app/.medusa/server
RUN mkdir -p static uploads && chown -R node:node static uploads
USER node
EXPOSE 9000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:9000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx","medusa","start"]
