# -----------------------------------------------------------------------------
# Stage 1: Base Node 22 + pnpm 10
# -----------------------------------------------------------------------------
FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install -g pnpm@10

# -----------------------------------------------------------------------------
# Stage 2: Install dependencies (with native build tools for better-sqlite3)
# -----------------------------------------------------------------------------
FROM base AS deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# -----------------------------------------------------------------------------
# Stage 3: Build React client & Hono Node server
# -----------------------------------------------------------------------------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm run build
RUN pnpm prune --prod

# -----------------------------------------------------------------------------
# Stage 4: Production runtime
# -----------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
WORKDIR /app

ARG GIT_SHA=dev
ARG GIT_COMMIT_TIME=

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_PATH=/app/data/cmoney.db
ENV GIT_SHA=$GIT_SHA
ENV GIT_COMMIT_TIME=$GIT_COMMIT_TIME

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 cmoney && \
    mkdir -p /app/data && \
    chown -R cmoney:nodejs /app

COPY --from=builder --chown=cmoney:nodejs /app/package.json ./package.json
COPY --from=builder --chown=cmoney:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=cmoney:nodejs /app/dist ./dist

VOLUME ["/app/data"]

USER cmoney
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/server/src/index.js"]
