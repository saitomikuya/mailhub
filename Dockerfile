# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm run worker:build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATA_DIR=/data
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium

# Install Chromium + CJK fonts for crisp PDF receipt rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-noto-cjk \
    fonts-liberation \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN groupadd -r mailhub && useradd -r -g mailhub -m mailhub \
  && mkdir -p /data && chown -R mailhub:mailhub /data

COPY --chown=mailhub:mailhub --from=builder /app/package.json ./package.json
COPY --chown=mailhub:mailhub --from=prod-deps /app/node_modules ./node_modules
COPY --chown=mailhub:mailhub --from=builder /app/.next/standalone ./
COPY --chown=mailhub:mailhub --from=builder /app/.next/static ./.next/static
COPY --chown=mailhub:mailhub --from=builder /app/dist-worker ./dist-worker
COPY --chown=mailhub:mailhub --from=builder /app/drizzle ./drizzle
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["sh", "-c", "node dist-worker/db/migrate.js && node server.js"]
