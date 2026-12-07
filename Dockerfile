# Metro Rush 99 game server: the Express + WebSocket server and the built
# client it serves, on Bun (bun:sqlite for races, leaderboards and ghosts).
#
#   docker build -t metro-rush-99 .
#   docker run -p 3000:3000 -v metro-data:/data metro-rush-99
#
# Settings are environment variables (apps/server/src/config.ts): PORT, HOST,
# DATA_DIR, NET_AUTHORITY, TRUST_PROXY, MAX_CONNECTIONS,
# MAX_CONNECTIONS_PER_IP, MAX_ROOMS, MAX_ROOM_PEERS, and for players' opt-in
# direct WebRTC links ICE_SERVERS or CLOUDFLARE_TURN_KEY_ID/_TOKEN.

ARG BUN_VERSION=1.4.4

# --- Dependencies: only the manifests, so this layer is cached until they change.
FROM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/content/package.json packages/content/
COPY packages/shared/package.json packages/shared/
COPY packages/sim/package.json packages/sim/
COPY packages/storage/package.json packages/storage/
# An optional CA for a TLS-intercepting proxy: docker build --secret id=ca,src=proxy-ca.crt .
RUN --mount=type=secret,id=ca \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    bun install --frozen-lockfile

# --- Build: the client into dist/.
FROM deps AS build
COPY . .
RUN bun run content:check && bun run build

# --- Runtime: production dependencies, the server's sources and the built client.
FROM oven/bun:${BUN_VERSION}-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data
COPY package.json bun.lock bunfig.toml tsconfig.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/content/package.json packages/content/
COPY packages/shared/package.json packages/shared/
COPY packages/sim/package.json packages/sim/
COPY packages/storage/package.json packages/storage/
RUN --mount=type=secret,id=ca \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    bun install --frozen-lockfile --production && rm -rf /root/.bun/install/cache
COPY apps ./apps
COPY packages ./packages
COPY src ./src
COPY content ./content
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# The server shuts down gracefully on SIGTERM (players are told to reconnect).
STOPSIGNAL SIGTERM
CMD ["bun", "apps/server/src/index.ts"]
