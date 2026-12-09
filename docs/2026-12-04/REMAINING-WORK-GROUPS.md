# Remaining work — grouped lanes (coordinator, 2026-12-09)

Everything still open, grouped by **write scope** so lanes can run concurrently. Groups A/B/C are disjoint from
L34's rename footprint (runtime/machines/workflows/contracts/client/bootstrap); runs (walks) are read-only against
the running stack. L34 is the only lane that touches shared names, which is why it runs alone among *code* lanes.

## Already done (needs only truth-up in the backlog)

- **A5** cutover — merged + live walk passed (`docs/2026-12-08/WALK-A5-CUTOVER.md`).
- **G3** signup — merged + live walk passed, five steps incl. `invite` (`docs/2026-12-08/WALK-G3-SIGNUP.md`).
- **A5c** — decided (hard rename, no compatibility); being executed as **L34**.

## Group 1 — LIVE WALKS (verification, no code unless a walk finds a defect)

Environment: the stack on merged `main` (API `:3100`, edge `:8787`, client `:5173`, Postgres, S3, ClickHouse,
Redis, ZITADEL). Each walk records its own `docs/progress/walk-<batch>.md`; the coordinator folds results into
`docs/progress/WALKS.md`.

| Batch | Rows | Scope | Lane |
|---|---|---|---|
| **1A — editor/content** | W1 collab two-tab, W4 comments, W5 trace/promote, W8/W12 host purge | browser + API + DB | `walk-a` |
| **1B — forms/AI/share** | W2 remainder (date range, bulk mutation, archived closed page, embed host), W3 remainder (mock banner, stale digest, publish/submit), W10 share/reviewer/revoke | browser + API | `walk-b` |
| **1C — capture/replay/queue** | W9 capture (ticket→presigned→magic-byte→settlement→mail), W13 fresh ≥70 s recording surviving an s3 restart, W14 budget raise→expiry, W7 drafts park→approve→apply | API + S3 + ClickHouse + workers | `walk-c` |

Order matters only inside a batch; the three batches can run in parallel (different admin areas). W6/W11 remain
skipped by owner.

## Group 2 — BUILD (code; starts after L34 merges, because both touch shared vocabulary)

| Lane | Row | Content | Scope |
|---|---|---|---|
| **L36–L41** | **F4** | the six agents (site builder, audience, migration, localization, ops, analyst): plan first, then one lane per agent, sequential merges | `domains/agent/**`, verticals, client surfaces, contracts |
| **L42** | D2/D5 leftovers | share surface gaps + preview-staging script wiring that W10/W11 expose | per walk findings |
| **L43** | E3 live observation | KEDA/scale observation + V4 extras — **deferred by owner**; only if re-scoped | infra/docs |

## Group 3 — OWNER/OPS (cannot be closed by an agent)

A6 (enable sweeps), C3 (real R2 export), EXT-02 (bucket policy/versioning), E4 (hardening apply + restore rehearsal),
H1/H2/H4 (dev S3 signature/credentials/rotation), E3 live observation (deferred), R-01/R-04 (deferred).

## Group 4 — TRUTH-UP (docs only; safe during L34)

Backlog rows A5 → VERIFIED, G3 → VERIFIED, A5c → decided; WALKS.md updated with batch results; ISSUES
E-05/E-06 closed, new E-07 (Nango connect wipes slug — already E-05), E-08 (invite erased — fixed in L35).

## Assignment now (parallel)

- Running: **L34** (rename).
- Running: **walk-a**, **walk-b**, **walk-c** on the current stack (read-only; findings become fix lanes).
- Running: **F4 plan** (read-only design of the six agents; no code until L34 merges).
- Coordinator: truth-up + merge/migration/re-walk of L34.
