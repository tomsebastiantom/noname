# Documentation site accuracy audit

Date: 2026-11-14
Status: findings + applied fixes + update plan
Scope: `apps/docs` (the Docusaurus site at `pnpm docs:dev`) against the current checkout
Related: [`DOCUMENTATION-AUDIT-INDEX.md`](../2026-09-14/DOCUMENTATION-AUDIT-INDEX.md),
[`DOCUSAURUS-DIATAXIS-MIGRATION-PLAN.md`](../2026-09-14/DOCUSAURUS-DIATAXIS-MIGRATION-PLAN.md)

## Verdict

The site is **accurate for the platform as it existed on 2026-09-14, and wrong as a description of today's platform**.
Nothing in it is maliciously wrong — it simply stopped. Between the last content commit (2026-10-24) and today,
**310 commits** landed, 104 of them features, and none of them reached a page. The platform gained a control plane,
a measurement service, a schedule runner, tenant lifecycle and a cluster deployment story; the site still describes
a platform whose most advanced server surface is Evidence + Machines + Capabilities.

It is not only *incomplete* — it had drifted into *incorrect* in three places, which is why a checker now exists.

## Numbers

| Measure | Value |
|---|---|
| Pages on the site | 60 |
| Pages verified 2026-09-14 (61 days ago) | 57 |
| Pages newer than that | 3 (`ADR-0012` 2026-10-10, `ADR-0013` 2026-10-24, `history/audit-reports` 2026-10-03) |
| Commits since 2026-09-15 | 394 |
| Commits since the site's last content commit | 310 |
| Feature commits since 2026-09-15 | 104 (eval 27, agent 10, console 8, tenant 7, release 11, cluster/k8s 9, audit 5) |
| Server domains today | 21 |
| Mounted API route groups | 25 mounts over 23 prefixes |
| API pages on the site | 3 (`evidence`, `machines`, `capabilities`) |
| Pages with `source_paths` (a claim traced to code) | 6 of 60 |

## What was actually wrong (not just missing)

### 1. Dead source references

Three citations pointed at code that no longer exists. None of them could fail loudly, because nothing checked.

| Page | Claim | Reality |
|---|---|---|
| `concepts/analytics-observability-agents` | `packages/server/src/domains/ai-pipeline` | renamed to `domains/ai-generation` in `094e566` |
| `concepts/edge-and-personalization` | `packages/server/src/domains/context` | deleted in `243a42b`; the boundary is now `domains/audiences` |
| `decisions/ADR-0012` | `shared/agent-token.ts` as implementation evidence | the `nag.` token was retired for ZITADEL token exchange; verification is `agent-jwt.ts` / `zitadel-token.ts` |

### 2. Instructions that cannot work

`operations/local-stack` and `get-started/build-your-first-store` said: start Podman Compose, run `pnpm dev`, open
`localhost:5173`. `pnpm dev` is `@noname/server` only — there is no process on 5173, and the client never starts.
Since 2026-10-31 the maintainer machine runs infra in Rancher Desktop/k8s with `pnpm rancher up|env|status|forwards`,
which the site did not mention at all. The tutorial as written fails at step 3.

### 3. Stale authority links

Three pages sent readers to `docs/2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md` as "the current status". That document
was superseded by `2026-10-23/CODE-VERIFIED-STATUS.md` and `2026-11-07/IMPLEMENTATION-ROADMAP.md`.

## What shipped and never reached the site

Every item below is implemented, has a dated record in `docs/`, and has no page (or only a passing mention) here.

| Shipped area | Evidence in the repo | Site coverage |
|---|---|---|
| Eval service (checks, tiers, run envelope, queue/worker, cost reuse, determinism) | `packages/eval`, `docs/2026-11-07/EVAL-*` | none |
| Release control plane (record, environment, channels, pointer, definition pinning, migration policy) | `domains/release`, `docs/2026-11-07/RELEASE-D*` | one ADR only |
| Platform console + operator (tenant table, invite, backfill, promote/rollback, schedules panel) | `domains/tenant-provisioning`, `docs/2026-11-12/PLATFORM-CONSOLE.md` | none |
| Tenant lifecycle (registry, provisioning steps, soft delete, purge, offboarding) | `domains/tenant-registry`, `docs/2026-11-12/TENANT-PROVISIONING-RFC.md` | none |
| Audit trail (`platform.audit`, credential lifecycle, cross-org query + NDJSON) | `domains/evidence/platform-audit.ts`, `docs/2026-11-12/*` | none |
| Agent identity (ZITADEL token exchange, per-agent service accounts, rotation, rate limits) | `shared/agent-*.ts`, `docs/2026-11-07/AGENT-IDENTITY-MIGRATION.md` | one paragraph |
| Schedules (definitions in code, state in DB, BullMQ execution, run records) | `domains/schedules`, `docs/2026-11-14/SCHEDULES-RFC.md` | none |
| Cluster deployment and promotion (k3s, overlays, environments) | `deploy/`, `scripts/k8s.mjs`, `docs/2026-10-31/*` | none |
| Audiences and personalization (typed rule engine, experiences, attribution) | `domains/audiences`, `docs/2026-09-26/*` | one paragraph |
| Commerce operations (order ops, inventory reservation, refunds, customer history) | `packages/verticals`, `docs/2026-10-04/*`, `docs/2026-10-08/*` | none |
| Secrets and credentials (Vault modes, per-tenant keys, eval accounts) | `domains/secrets`, `docs/2026-11-07/VAULT-AUTH.md` | none |
| Notifications and webhooks | `domains/notifications`, `domains/webhooks` | one line |

The migration plan's own quality gates were also never built: item 7 ("add link checking and metadata checks in CI")
is the reason a two-month drift could accumulate invisibly.

## What was changed today

- **Dead references fixed** — `ai-generation`, `audiences`.
- **ADR-0012 amended** — implementation evidence repointed at `agent-jwt.ts` / `zitadel-token.ts`, a dated amendment
  note explains that the `nag.` token is history, and the retrospective citation is labelled as removed.
- **`operations/local-stack` rewritten** — both shapes (Rancher/k8s and Compose), `rancher up|env|status|forwards`,
  the three application processes with their ports, the `:5173 → :8787 → :3000` path, and the traps that actually bite.
- **`get-started/local-development` rewritten** — same truth, plus the full package map and `docs:build`/`docs:check`.
- **`get-started/build-your-first-store` fixed** — the tutorial can now succeed; the admin identity is stated
  (`admin@zitadel.localhost`, override before seeding).
- **Authority links corrected** on `index`, `vision`, `agent-project-orientation`.
- **`agent-project-orientation` package map completed** — `catalog`, `documents`, `eval`, `shared`, `browser-sdk`,
  and the server's new domains.
- **New guardrail: `pnpm docs:check`** (`scripts/check-docs-site.mjs`) — metadata, staleness, drift against the
  cited code, dead `source_paths`, dead cited paths, dead links, sidebar reachability. Options: `--json`, `--strict`,
  `MAX_AGE_DAYS`.

Current result: **60 pages, 0 errors, 0 warnings, 52 pages with no code anchor** (the count to drive down).

## How to correct and keep it correct

### Rule 1 — a page is a claim with an expiry date

Every page declares `status`, `owner`, `last_verified`, and — for anything describing mechanism — `source_paths`.
A page whose cited code changed after `last_verified` is wrong by definition. `pnpm docs:check --strict` proves it,
and CI should run it. This is the cheapest possible invariant: it needs no writer discipline, only a git call.

### Rule 2 — the dated record stays the evidence; the site carries the explanation

The repository already produces one dated note per feature. That note is the audit trail, not a tutorial. Add one
line to each new dated note while it is fresh:

```text
Docs site impact: concepts/eval-and-release-gates (new), reference/api/eval (update)
```

That single field turns "we forgot to update the docs" into a reviewable omission at the moment the context is
richest, instead of a two-month archaeology project later.

### Rule 3 — generate what can be generated

Hand-maintained API reference is why `reference/api` covers 3 of 20 route groups. Export the Hono/Zod route schemas
to `apps/docs/static/openapi.json` once, render it, and let pages explain *why* rather than restate *what*. Until
then, add route-group pages only for surfaces a reader can act on.

### Wave 1 — restore truth about the platform's centre of gravity (about 8 pages)

| Page | Type | Source of truth | Why first |
|---|---|---|---|
| `concepts/tenant-and-store-identity` | explanation | `domains/tenant-registry`, `docs/2026-11-12/TENANT-PROVISIONING-RFC.md` | every other page assumes this boundary |
| `concepts/permissions-and-scope` (replaces the stub `reference/permissions`) | explanation + reference | `packages/auth/src/permissions.ts`, `domains/auth/adapters/keto` | currently the emptiest page on the site |
| `architecture/control-planes` (update) | explanation | `docs/2026-11-07/PLATFORM-OPERATOR-DESIGN.md` | the page describes one plane; there are two now |
| `how-to/provision-a-tenant` | how-to | `POST /api/platform/tenants`, console panel | first operator journey anyone needs |
| `reference/api/platform` | reference | `bootstrap.ts` mounts `platform/{tenants,operators,schedules,audit}` | 4 route groups in one page |
| `concepts/eval-and-release-gates` | explanation | `packages/eval`, `RFC-RELEASE-GATE` | the platform's differentiator is unverifiable to a reader today |
| `operations/deploy-to-cluster` | how-to | `scripts/k8s.mjs`, `deploy/`, `K8S-RUNBOOK.md` | the only way to run parity |
| `concepts/schedules` | explanation | `domains/schedules`, `SCHEDULES-RFC.md` | new producer/consumer boundary |

### Wave 2 — depth for the two new subsystems (about 6 pages)

- `reference/api/eval` — run envelope, check ids, gate verdicts, `unverified` vs `block`.
- `reference/api/releases` — record, channel, pointer, promote/rollback, migration classification.
- `how-to/roll-out-a-release` — dry-run → wave → per-tenant verdict → rollback.
- `concepts/credential-lifecycle` — humans, agents, machine tokens, eval accounts, Vault modes.
- `concepts/audit-and-evidence` (extend the existing page) — business Evidence vs `platform.audit`.
- `reference/schemas/machine-definition` + `definition-version` pinning (planned in the migration plan, still absent).

### Wave 3 — the vertical story (about 5 pages)

- `concepts/commerce-operations` — orders, inventory reservation, refunds, customer history.
- `how-to/verify-a-checkout` (extend) — state the current limitation honestly and link the live verification record.
- `concepts/audiences-and-personalization` — typed subjects, experiences, attribution, flags.
- `reference/api/audiences` + `reference/api/webhooks`.
- `concepts/notifications-and-webhooks` — one page, two boundaries.

### Wave 4 — stop the hand-maintenance

- OpenAPI from route schemas → `reference/api/*` generated.
- `docs:check --strict` in CI, plus a docs-impact check on PRs touching `packages/server/src/domains/*`.
- A `stale-docs` label so an outdated page has the same status as a failing test.

## Deliberately not fixed

These are flagged, not corrected — they need an owner who can verify behaviour, and guessing would be worse than the
current vagueness:

- `operations/verify-a-checkout` — claims about Stripe Sandbox/Nango delivery were not exercised in this pass.
- `concepts/workers-and-deployment` — correct in shape, but silent about the k8s move; superseded by Wave 1.
- `concepts/cms-content-platform` — rich text, folders and collab claims were not re-verified.
- `reference/packages/fixtures` — states a single export (`@noname/fixtures/notifications`); still true, but the page
  is a placeholder, not a contract.
- `decisions/ADR-0004` — tenant boundary predates the registry/provisioning split; needs a supersession review.
