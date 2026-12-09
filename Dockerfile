# syntax=docker/dockerfile:1

ARG BUILDPLATFORM

FROM node:22-alpine AS base
RUN apk upgrade --no-cache && apk add --no-cache \
    libc6-compat \
    "libcrypto3>=3.5.10-r0" \
    "libssl3>=3.5.10-r0" \
    "busybox>=1.38.0-r9" \
    "ssl_client>=1.38.0-r9"
# Pin pnpm globally. We use `npm i -g` rather than corepack: corepack is being
# unbundled from newer Node and its registry-signature checks are a recurring
# CI failure. The version must match packageManager in package.json.
RUN npm install -g pnpm@11.6.0
WORKDIR /app

# ---- dependencies (incl. dev, for build + migrate) ----
# Install only the web workspace and its dependency closure.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/package.json
RUN pnpm install --filter web... --frozen-lockfile

# ---- build the standalone Next.js server ----
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=cache,id=nextjs-web-cache,target=/app/apps/web/.next/cache \
    pnpm --filter web run build --turbopack

# ---- compile architecture-neutral migrate/seed assets on the native runner ----
FROM --platform=$BUILDPLATFORM node:22-alpine AS migrator-base
RUN apk upgrade --no-cache && apk add --no-cache \
    libc6-compat \
    "libcrypto3>=3.5.10-r0" \
    "libssl3>=3.5.10-r0" \
    "busybox>=1.38.0-r9" \
    "ssl_client>=1.38.0-r9" \
    && npm install -g pnpm@11.6.0
WORKDIR /app

FROM migrator-base AS migrator-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/package.json
RUN pnpm install --filter web... --frozen-lockfile

FROM migrator-base AS migrator-build
COPY --from=migrator-deps /app/node_modules ./node_modules
COPY --from=migrator-deps /app/apps/web/node_modules ./apps/web/node_modules
COPY . .
RUN pnpm --filter web run build:migrator

# ---- source-free privileged migrate/seed job image ----
FROM base AS migrator
ENV NODE_ENV=production
COPY scripts/strip-runtime-package-managers.sh /tmp/strip-runtime-package-managers.sh
RUN /tmp/strip-runtime-package-managers.sh / --container-root \
    && rm /tmp/strip-runtime-package-managers.sh
COPY --from=migrator-build /app/dist/migrator/ ./
CMD ["sh", "-c", "node /app/migrate.mjs && node /app/seed.mjs"]

# ---- minimal production runner ----
# outputFileTracingRoot is the repo root, so the standalone bundle nests the app
# under apps/web/. Entrypoint is apps/web/server.js; public + static are not
# auto-copied into the standalone tree, so copy them into the nested app path.
FROM base AS runner
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY scripts/strip-runtime-package-managers.sh /tmp/strip-runtime-package-managers.sh
RUN /tmp/strip-runtime-package-managers.sh / --container-root \
    && rm /tmp/strip-runtime-package-managers.sh \
    && addgroup -g 1001 -S nodejs \
    && adduser -S nextjs -u 1001
COPY --from=build /app/apps/web/public ./apps/web/public
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
RUN mkdir -p /data/uploads && chown -R nextjs:nodejs /data
USER nextjs
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "apps/web/server.js"]
