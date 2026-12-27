# App image (API + worker share one image; the command differs).
#
# This is a **dev-grade** image on purpose: it runs the TypeScript entrypoints through Bun from the
# real source tree rather than a compiled `dist/`. That keeps the move into Kubernetes honest and fast
# while the checks are still being built, and it avoids pretending a production build pipeline exists
# before it does. Tracked in the migration status doc as a follow-up: `tsc` build + pruned prod deps.
#
# Build context is the REPOSITORY ROOT (see deploy/app/.dockerignore):
#   podman build -f deploy/app/server.Containerfile -t localhost/noname-api:dev .
FROM oven/bun:1.5.0

ENV NODE_ENV=development

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates git openssl && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY . .
RUN bun install --frozen-lockfile

# The server resolves the repository root for env/asset lookups, and `load-env` reads .env from there;
# in the cluster the environment comes from a Secret instead, so nothing is baked in.
WORKDIR /app/packages/server
EXPOSE 3000
CMD ["bun", "src/index.ts"]
