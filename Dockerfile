# syntax=docker/dockerfile:1

# Targets:
#   runtime (default): the API. Production dependencies and compiled output only.
#   migrate:           one-off job that applies database migrations. Run it
#                      before rolling out a new runtime image.

# Pinned by digest so a re-pushed tag cannot change what we build on.
# Dependabot proposes new digests, subject to its 7-day cooldown.
FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS base
WORKDIR /app

# Full install, including dev dependencies: TypeScript and the Prisma CLI are
# needed to generate the client and compile.
FROM base AS dependencies
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci

FROM dependencies AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM dependencies AS migrate
ENV NODE_ENV=production
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# --omit=optional: @prisma/client declares the Prisma CLI and TypeScript as
# optional peers, so --omit=dev alone keeps ~150 MB the API never loads. The
# only other optional package is pg-cloudflare, used on Cloudflare Workers only.
# --ignore-scripts: the postinstall `prisma generate` is not needed here; the
# generated client is already compiled into dist/generated.
RUN npm ci --omit=dev --omit=optional --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/server.js"]
