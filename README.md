# noname

Open source (Apache-2.0) AI-native platform. One server replaces CMS, analytics, A/B testing, personalization, and AI content generation. UI is JSON. AI generates it.

## Prerequisites

- **Node.js** >= 20
- **Bun** >= 1.5 (https://bun.sh/docs/installation)
- **Docker** (Docker Desktop or Podman) for local services

Use either `docker compose` or `podman compose` — both work with `docker-compose.yml`.

## Quick Start

### One-time setup

```bash
# 1. Clone & install
git clone <repo-url> && cd noname
bun install

# 2. Copy environment config
cp .env.example .env
cp packages/server/.env.example packages/server/.env
# Edge: packages/workers/.dev.vars needs WORKER_SERVER_SECRET (same value as root .env)

# 3. Start infrastructure (Postgres, Dragonfly/Redis, ClickHouse, ZITADEL, Keto, Vault, S3, Nango, Jaeger)
podman compose up -d   # or: docker compose up -d

# Wait until services are healthy (~30s for ZITADEL on first boot)
podman compose ps

# 4. ZITADEL OIDC app + demo org id in .env + client oidc.json
bun run init:zitadel

# 5. Apply DB schema from the migrations (fresh DB only — use compose down -v to reset).
#    db:migrate, not db:push: the submissions search column is generated from a SQL function, which
#    push cannot create (and would drop).
bun --filter @noname/server db:migrate

# 6. Seed demo layout (requires the API running — start it per "Dev setup" below, then re-run this)
bun run seed:demo

# 7. Seed the platform-owned admin panel/route registry (no API needed; needs DATABASE_URL + PLATFORM_ORG_ID)
bun run seed:admin-registry
```

**Admin panels and routes are data, not code.** `bun run seed:admin-registry` writes the canonical
`admin_panel` / `admin_route` records into the platform org through the same registry service the
manager API uses (validation, drafts, publication snapshots, audit). It is non-destructive and
idempotent: deterministic document ids/keys mean a re-run creates missing seed records, retries a
never-published draft left by an interrupted run, and never overwrites operator edits. To reset,
start from a fresh database
(or `podman compose down -v`), run `bun --filter @noname/server db:migrate`, then
`bun run seed:admin-registry` again; there is no static admin route fallback. The reserved manager
route (`/admin/platform/admin-routes`, system route) is part of this seed and cannot be archived.

### Dev setup — start order (every day)

Run **infra once** (step 3 above). Then start **three app processes on the host** — edge does **not** run in Docker; use wrangler like client and server.

| Order | Terminal | Command | URL |
|-------|----------|---------|-----|
| 1 | — | `podman compose up -d` (if not already up) | — |
| 2 | API | `bun run dev` | http://localhost:3000 |
| 3 | Edge | `bun --filter @noname/workers dev` | http://localhost:8787 |
| 4 | Client | `bun --filter @noname/client dev` | http://localhost:5173 |

Then open the site:

```text
http://yogastore.localhost:5173
```

(After `bun run seed:demo` — store slug `yogastore` resolves to the demo org. See [Phase 3 slug](./docs/2026-07-25/PHASE-3-STORE-SLUG.md).)

Optional commerce extension demo: `bun run seed:demo:commerce` (after `bun run seed:demo`).

**Request path:** browser → client `:5173` → proxies `/api` → edge `:8787` → JWT + HMAC → API `:3000`.

**Sign in:** open `/login` on the org subdomain → email/password → server brokers ZITADEL Session API → token stored → Bearer on API calls. See [`EMBEDDED-LOGIN.md`](./docs/2026-07-25/EMBEDDED-LOGIN.md).

**Fresh database:** wipe volumes and re-bootstrap auth — local `zitadel_keys/` is **not** removed by compose and will break `init:zitadel` if left behind.

```bash
podman compose down -v && podman compose up -d
# Wait for ZITADEL HTTP (Podman health may lag — prefer curl):
curl -sf http://localhost:8080/.well-known/openid-configuration >/dev/null

bun run init:zitadel          # auto-refreshes stale machine key from compose volume
bun --filter @noname/server db:migrate   # schema from migrations (see step 5)
bun run dev                   # terminal 1 — restart so API loads new .env
bun run seed:demo             # terminal 1 still running, or re-run after API up
```

`init:zitadel` validates the cached machine key against ZITADEL; if it fails (common after `down -v`), it pulls the fresh key from the `zitadel_keys` compose volume and recreates `login-client.pat`. **Restart the API server** after init so it picks up the new `ZITADEL_DEMO_ORG_ID` / `ZITADEL_CLIENT_ID`.

```bash
# All three app processes (copy into separate terminals):
bun run dev
bun --filter @noname/workers dev
bun --filter @noname/client dev
```

## Environment

Copy `.env.example` to `.env` at the project root:

| Variable | Default | Service |
|----------|---------|---------|
| `DATABASE_URL` | `postgres://noname:noname_dev@localhost:5432/app` | Postgres |
| `REDIS_URL` | `redis://localhost:6379` | DragonflyDB (Redis-compatible) |
| `CLICKHOUSE_URL` | `http://localhost:8123` | ClickHouse |
| `ZITADEL_ISSUER` | `http://localhost:8080` | ZITADEL auth (OIDC issuer) |
| `WORKER_SERVER_SECRET` | (shared secret) | HMAC trust between edge worker and API server |
| `VAULT_ADDR` / `VAULT_TOKEN` | dev defaults in `.env.example` | HashiCorp Vault: LLM credentials and org secrets |

LLM provider keys are **not** environment variables: providers, models and defaults are seeded
records, and keys are added as platform or org credentials in the LLM admin surface (stored in Vault
at `noname/platform/llm/<credential-id>` / `noname/orgs/<org-id>/llm/<credential-id>`). There is no
env key, base URL or model fallback in the runtime; a missing key fails with a typed LLM error.

Copy `packages/server/.env.example` to `packages/server/.env` for R2/S3 asset storage config.

## Infrastructure

All services run via Docker Compose:

```bash
podman compose up -d         # start everything (or docker compose up -d)
podman compose ps            # check status
podman compose logs -f       # tail all logs
podman compose down -v       # tear down + delete data
```

| Service | Port | Purpose |
|---------|------|---------|
| **Postgres 16** | 5432 | Primary DB — JSONB content, ACID transactions |
| **DragonflyDB** | 6379 | Redis-compatible — cache + BullMQ queue backend |
| **ClickHouse** | 8123 (HTTP) / 9001 (native) | Columnar analytics — event ingestion, aggregations |
| **ZITADEL** | 8080 | Self-hosted auth — OIDC, MFA, SSO |
| **S3 emulator** | 9000 | R2-compatible asset storage for local dev |
| **Jaeger** | 16686/4318 | OpenTelemetry tracing UI |

## Packages

```
noname/
├── packages/        → 12 workspace packages
│   ├── server/      → API server (Hono + Node.js) — 17 DDD domains
│   ├── browser-sdk/ → Client SDK — analytics, errors, trace, flags, replay
│   ├── client/      → Storefront bundle — React 19 + json-render + Module Federation
│   ├── workers/     → Cloudflare Edge Worker — JWT, KV cache, SEO prerender
│   ├── cli/         → Developer CLI (skeleton)
│   └── (also) auth, documents, extensions, fixtures, seeding, shared, verticals
├── apps/
│   └── docs/        → Docusaurus docs site
├── docs/            → Architecture decisions, domain plans
├── scripts/         → compose hooks, init, and demo seeds (see scripts/README.md)
└── docker-compose.yml → Local dev infrastructure
```

## API Server (`packages/server`)

```bash
bun run dev                          # start dev server (bun --watch)
bun --filter @noname/server dev  # same, explicit

# Database
bun --filter @noname/server db:migrate  # apply migrations (the supported path; db:push cannot express the
                                         # generated search column and drops it on a migrated DB)
bun --filter @noname/server db:generate # generate migrations
```

### API Routes

| Route | Domain |
|-------|--------|
| `/api/documents/:type` | Content + layout CRUD |
| `/api/storefront/content` | Public content projection |
| `/api/runtime/:id/:event` | State machine runtime (instances and transitions) |
| `/api/capabilities/*` | Generic server execution + commerce checkout |
| `/api/flags` | Feature flags + evaluation |
| `/api/audiences` | Audience definitions, experiences, attribution |
| `/api/agents/tasks` | AI agent task manager |
| `/api/analytics/*` | Event tracking + queries |
| `/api/edge/*` | Edge worker bridge |
| `/api/eval/*` | Verification runs and gate verdicts |
| `/api/releases/*` | Release records, channels, tenant pointers |
| `/api/tenants/*` | Tenant catalog manifests + component publishing |
| `/api/platform/*` | Operators, tenants, schedules, credentials, audit (platform org only) |

The full mount list is `packages/server/src/bootstrap.ts`; the API is not exhaustively documented here. This table is
a map, not a contract.

## Edge Worker (`packages/workers`)

**Local dev:** run on the host with wrangler (not in `docker-compose.yml`). Same as client/server — restart when you change worker code.

```bash
bun --filter @noname/workers dev    # :8787 — start before or with client (client proxies /api here)
bun --filter @noname/workers deploy # deploy to Cloudflare (production)
```

The client rspack dev server proxies `/api` → `http://localhost:8787`. The worker validates JWT, signs HMAC, and proxies to the API at `:3000`. It does **not** have direct DB access.

See `docs/2026-07-11/EDGE_WORKER.md` and `docs/2026-07-25/AUTH-IDENTITY.md`.

## Development

```bash
# From project root:
bun run lint         # Bun lint — lint scripts and packages
bun run format       # Bun fmt — format scripts and packages
bun run check        # Bun check — typecheck root scripts
bun run typecheck # Bun check — typecheck all packages
bun run test      # Bun test — run all tests

# Documentation site (apps/docs)
bun run docs:dev     # Docusaurus dev server
bun run docs:build   # production build; broken links fail the build
bun run docs:check   # metadata, staleness, drift against cited code, dead links, orphans
```

## Architecture

```
Visitor → Cloudflare Edge Worker (JWT, cache, SEO prerender)
              │
              ▼
         API Server (Hono + Node.js)
              │
    ┌─────────┼─────────┬──────────┬──────────┐
    │         │         │          │          │
 documents  runtime     context    flags     agent
    │         │         │          │          │
    └─────────┴─────────┴──────────┴──────────┘
              │
         Postgres + ClickHouse + DragonflyDB
```

All 17 domains follow Domain-Driven Design: `ports.ts` → `entity.ts` → `service.ts` → `adapters/postgres.ts` → `api.ts` → `index.ts`.

Auth is handled at the edge (ZITADEL JWT validation + HMAC signing). See `docs/2026-07-13/AUTH.md`.

## Licence

**Apache License 2.0** — see [LICENSE](LICENSE) and [NOTICE](NOTICE). You may use, modify, and
distribute this software, including commercially, under the terms of that licence.

Two things the licence deliberately does not give you:

- **The name.** [TRADEMARK.md](TRADEMARK.md) explains what you may call your deployment and your fork.
- **The right to relicense it.** The project owner keeps that option for future releases, which is what
  the [CLA](CLA.md) preserves for outside contributions — see [CONTRIBUTING.md](CONTRIBUTING.md).
