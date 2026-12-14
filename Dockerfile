# ============================================================================
# SerialGuard MCP — Enterprise Multi-Stage Docker Build
# Stage 1: build (native deps compile)
# Stage 2: runtime (distroless-like slim, non-root user, minimal image)
# ============================================================================

# ---------- Stage 1: Builder ----------
FROM node:22-bookworm-slim AS builder
WORKDIR /build

# System deps for native modules (serialport node-gyp)
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY ui ./ui
COPY policies ./policies

RUN npm run build

# Prune devDependencies for runtime image
RUN npm prune --omit=dev

# ---------- Stage 2: Runtime ----------
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

# curl for container healthcheck; tini for proper PID 1 signal handling
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl tini \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home /app app \
    && mkdir -p /app/data \
    && chown -R app:app /app

ENV NODE_ENV=production
ENV PORT=3456
ENV FIELDBUS_BIND_HOST=0.0.0.0
ENV MODBUS_TCP_PORT=15502
ENV MQTT_BROKER_PORT=1883

COPY --from=builder --chown=app:app /build/node_modules ./node_modules
COPY --from=builder --chown=app:app /build/dist ./dist
COPY --from=builder --chown=app:app /build/package*.json ./
COPY --from=builder --chown=app:app /build/policies ./policies

USER app
EXPOSE 3456 15502 1883

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3456/health/live || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
