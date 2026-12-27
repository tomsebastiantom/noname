# Residuals + D-039..D-042 / D-048 fix plan — 2026-12-26

**Owner instruction:** fix the remaining residuals and open D-039–D-042/D-048 the same way as the previous run —
grouped disjoint lanes, agents, dual Standards + Spec/DDD/security review, root-cause/OSS-precedent fixes, full gates
and live verification.

## Pinned inputs

| Input | Value |
|---|---|
| `BACKLOG` | `docs/2026-12-26/OPEN-DISCOVERIES-CLOSURE.md` residuals, `docs/progress/discoveries.md` D-039–D-042/D-048 |
| `CONTRACT` | `docs/AGENT-OPERATING-CONTRACT.md` |
| `STATE` | `.dsh/runs/2026-12-26-residuals-closure/state.json`, `.dsh/current-run` |
| `LEDGER_DIR` | `docs/progress/L103.md` … `L110.md`, coordinator `docs/progress/coordinator.md` |
| `PLAN` | this file |
| `GATE_CMD` | `pnpm verify` + `pnpm verify:db` |
| `UI_CMD` | DSH sidebar browser walk on merged head, writers stopped |
| base | `main` `19c06193` |

## Verified open / scope

- **D-039** (P2): preview-selected models import through N sequential `addLlmModel` calls, each stored `source:"manual"`;
  refresh retires only fetched rows.
- **D-040** (P3): `admin_ai` panel labels absent from fr-CA; the 8 value maps are nested records the pack validator
  cannot translate (need flattening).
- **D-041** (P2): key-edit/org/member policy pickers and defaults list unavailable catalogue rows (Add-key filters).
- **D-042** (P2): platform LLM console Models table unbounded (no search/filter/pager).
- **D-048** (P2): dev agent mint 401 `invalid_client` — env client id points at a deleted ZITADEL app; no script
  creates the confidential token-exchange client; `enableImpersonation` unset.
- **L96 residuals:** concurrent terminal-replace race in `enqueueLlmRefreshOn`; domain LLM tests import the
  composition root.
- **L99 residual:** draft lifecycle audits are HTTP-edge-only; service/generated workflow authoring is unaudited.
- **L100 residuals:** finalized/failed lifecycle attempts retained with no sweep (real hygiene gap); 30 s project-role
  cache window and lock-pool 2 are accepted operational bounds (to be made explicit/configurable or recorded);
  SUSPENDED has no unlock because ZITADEL v2 exposes no unsuspend (decision).
- **L101 residual:** access summary reads whole-tenant teams/collections + uncapped `findDocumentsByIds` before
  in-memory keyset.
- **L102 residuals:** (a) no durable uniqueness for live `notification_email.template_key`; (b) synchronous estate-wife
  repair; (c) signup provisioning vocabulary omitted `notification_templates`.
- **D-007/D-009/D-015/D-017:** owner-skipped tooling debt (unchanged).

## Lane waves (3 worktrees: L62/L63/L64)

| Lane | Worktree | Findings | Scope |
|---|---|---|---|
| **L106** LLM refresh queue hygiene | L64 | L96 queue race + domain worker seam | `composition/llm-refresh-queue.ts`, new `domains/llm/refresh-job.ts`, domain tests/imports, Redis mutex |
| **L104** auth lifecycle hygiene | L62 | L100 retention/sweep + cache/lock-pool decisions | auth attempts schema/adapter/schedule/sweep, `service-authorizations` cache invalidation, `composition.ts` env-configurable pool, tests |
| **L105** agent-client bootstrap | L63 | D-048 | `scripts/init/*` idempotent confidential token-exchange client + impersonation policy + env writes + tests; coordinator runs it |
| **L103** LLM catalogue + console | L62 (after L106) | D-039, D-040, D-041, D-042 | contracts/server import batch, client create flow + shared available-only picker + platform pager, fr-CA flatten/labels, catalog/layout-defaults, tests |
| **L107** workflow draft audit seam | L63 | L99 residual | move/create/save/publish/retire audit into workflow service authority, generated workflows, remove route-only emission, tests |
| **L108** access-summary bounded catalog reads | L64 | L101 residual | cursor-aware catalog ports + SQL keyset + capped document reader + concurrent index, route/summary tests |
| **L109** live notification-template uniqueness | L62 | L102 (a) | partial unique live template index + dedupe migration + typed conflict mapping |
| **L110** signup step vocabulary | L63 | L102 (c) | open step enum, one current seven-step vocabulary (pre-prod current-only owner correction), labels/fallback, required platform onboarding label, tests |
| **L111** async notification-template repair | L64 | L102 (b) | durable repair runs/results + queue/progress routes, bounded audit, tests |
| **L112** remove pre-prod LLM label compatibility | L64 (after L111 dispatch) | owner correction | require flattened LLM labels/notice, remove old-spec fallback and compatibility tests |
| **L113** clear module-state ratchet failure | L64 (after L112 merge) | full-verify gate | move L106 lazy mutex state out of module scope; verify module-state test |
| **L114** human platform operator manifest | L62 (final repair) | platform console live walk | resolve platform-project grants for a human in platform org so `/api/admin/manifest` returns platform routes |
| **L115** provider-scoped credential model picker | — | live platform form | **superseded by L116/L117 and folded into the guided setup**; no separate implementation |
| **L116** platform provider setup backend | L63 | owner decision | draft-key preview + atomic provider/credential/selected-fetched-models commit |
| **L117** platform provider setup UI | L63 (after L116) | owner decision | one guided wizard; remove old platform creation forms; provider-scoped edit pickers |
| **L119** provider setup backend extension | L62 | L117 review P1/P2 | manual model fallback in setup + atomic existing-provider credential setup with fetched-model import |
| **L120** explicit setup verification skip | L62 (after L119) | L117 review P2 | providers without a listing endpoint can save manually with explicit unverified audit |

Wave 1: L106, L104, L105. Wave 2: L103, L107, L108 (L103 after L106 merged). Wave 3: L109, L110, L111. L109/L110/L111
may run together (disjoint files; all re-use provisioning).

**Owner correction (2026-12-26, during wave 3):** pre-prod, **no legacy/backward-compatibility shims**. L110 was
reworked current-only (seven steps, no v1/v2 negotiation); L112 removes the comparable L103 old-stored-spec
optional/fallback compatibility. Follow-ups/repairs: reseed/republish admin labels/panels after deploy.

## Required decisions / precedent

- **L103:** source fetched batch import endpoint (Open WebUI source-tagged catalogue, LiteLLM provider sync); flatten
  value-map props to scalar labels as L94 Integrations precedent; one shared available-only selector (server remains
  validator); shared 25/page pager/search/provider filter for platform Models (LiteLLM/Open WebUI/OpenRouter).
- **L104:** attempts retention via schedule (Temporal/Cadence closed-execution retention, BullMQ removeOnComplete;
  dry-run default, bounded, never open rows); cache invalidation via in-process + cross-replica signal (repo
  tenant-settings event pattern) or explicitly retain 30 s trade; env-configurable lock pool (min 2); SUSPENDED no
  unlock confirmed as IdP-forced decision.
- **L105:** idempotent agent client creation/rotation + impersonation policy (ZITADEL token-exchange docs; repo init
  script precedent); never log secret; no git-tracked secret.
- **L107:** service-layer audit (GitHub/GitLab service audit logs) with one emission per successful act, request id
  ambient, both production compositions wired.
- **L108:** Keto remains grant authority; SQL keyset over candidates (OpenFGA ListObjects/Keto subject query; no
  second projection unless explicit follow-up), concurrent index, no wire cursor change.
- **L109:** partial unique index (Django conditional UniqueConstraint/Rails partial unique index) as invariant, lock
  for read-modify-write; durable repair runs (BullMQ job progress, Kubernetes Job status, Stripe 202+operation poll).
- **L110:** pre-prod current-only (owner correction): one ordered seven-step vocabulary, open step name and fallback
  label for future step names; no version negotiation or second step list.

## Gates / closure

Scoped tests/typecheck/biome per lane; coordinator runs full `pnpm verify`, `pnpm -r build`, `pnpm check:surface`,
`pnpm verify:db` on a scratch DB, dual reviews per lane, then live walk on merged head (including agent mint/re-mint
after L105 runs against the remote IdP, D-039/41/42 console checks, D-040 fr-CA, L108 drawer, L109/L110 signup).
