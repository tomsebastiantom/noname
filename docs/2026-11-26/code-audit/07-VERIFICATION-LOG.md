> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Lead verification log — what I re-checked myself, and what changed

> **Date:** 2026-11-26 · **Status:** analysis only
> Twenty-three parallel auditors produced the package documents. This log records the claims the lead
> **re-read against source**, the two **measurements that were wrong and were corrected**, and the
> findings whose severity depends on a runtime fact that was not exercised. It exists so a reader can
> tell which statements have been double-checked and which rest on one auditor's reading.

---

## 1. Claims re-verified in source (and the result)

| Claim | Check performed | Result |
|---|---|---|
| `WRK-01` — the live edge secret is committed | compared the value in `docs/2026-07-13/AUTH.md:72,81` to the working `packages/workers/.dev.vars` and root `.env` without printing it | **confirmed**: all three hold the same 32-char value; a real secret is in HEAD and history |
| `SRV-CM-01` — 4 of 7 webhooks fail open | read `sendgrid-webhook.ts:87` (`if (publicKey) { verify }`), `postmark-webhook.ts` (no verifier at all), `brevo-webhook.ts:9-19` (secret optional), `mailgun-webhook.ts:105` | **confirmed** |
| `SRV-CX-01` / reports — literal secret fallback | read both `secret()` functions; checked `.env.example` for `PREVIEW_SESSION_SECRET`, `REPORTS_LINK_SECRET`, `AUTH_SECRET` | **confirmed**: neither var is declared in any env example, so the literal is the deployed value unless set out of band |
| `SRV-EX-04` — the timeout does not stop the run | read `workflows/service.ts:107-117` | **confirmed**: `Promise.race` with a resolved sentinel; no `AbortController`, the work continues |
| `SRV-EX-08` — `human_approval` is dead, 2 tools unauthorized | `git grep human_approval` over `packages/` returns **only** `agent/mastra/guards.ts`; read the guard consumer (`isToolDenied` reads `"denied"` only) | **confirmed** |
| `SRV-ID-01` — permission is tenant-agnostic | read `auth/guards.ts:178-217` (permissions from token claims / ZITADEL lookup keyed by the header org) and `auth/routes/config.ts` (target org from the path); traced the edge's `resolveProxyOrgId` → `siteIdFromPath` | **confirmed with a mechanism note**: the edge makes header org = path org, and that does *not* save it, because the permission check has no tenant dimension. The finding is correct; the precise reason is the second half, not "the two strings differ" |
| `SRV-ID-03` — header identity when the secret is unset | read `shared/org.ts:64-105` (module-scope secret read, HMAC optional when unset) | **confirmed** |
| `EXT-01` — third-party code in the platform origin | read `client/src/catalog-loader.ts:90-103` (`registerRemotes` + `loadRemote` from a manifest URL); no CSP in `packages/` | **confirmed** |
| `CLI-03` — MF shared versions are stale | read `mf-init.ts:40,52` (`0.19.0`) vs `client/package.json` (`^0.20.0`) | **confirmed** |
| `CAT-01` — nothing validates props on write | read `documents/services/layout-helpers.ts:14-18` (object check only); `git grep validateCatalogElement` → only `eval/src/checks/manifest.ts:130` | **confirmed** |
| `LAY-03` — login provider list is discarded | read `layout-defaults/src/specs.ts:51-64` (`providers: ["google"]` in config, `providers: {google: …}` in labels) and `documents/src/catalog-props.ts:9-13` (last-wins spread) | **confirmed**: the array is overwritten by the label object |
| `CON-01` — the client never runs the schema | read `client/src/lib/api.ts:100-123` (`return (await res.json()) as T`) | **confirmed** |
| `SRV-DO-05` — dataset permission never read | `git grep '\.permission'` in `domains/reports` → **no reads**, only the declaration at `datasets.ts:30` | **confirmed** |
| `SRV-DO-01` — unbounded DELETE in a request path | read `audiences/adapters/postgres.ts:496-498` (`.delete(...).where(lte(expiresAt, at))`, no org predicate, no limit) | **confirmed** at the adapter; caller context as documented |
| `VER-02` — money moves before the commit | read `verticals/src/commerce/capabilities.ts:1091-1115` | **confirmed**: `provider.createRefund` at :1091, idempotency key derived from `instance.revision` at :1098, CAS at :1109 |
| `EVAL-10` — a sweep can become the verdict | read `release/verdict.ts` `lookup()`: `listRecords({type: EVAL_RUN_TYPE, limit: 5})` → `rows[0]`, no mode filter | **confirmed** |
| `VER-03` — the delete test fails | not re-run; the auditor's file list is cited in `PKG-verticals.md` | **accepted as reported** (`static-only`) |

---

## 2. Measurements that were wrong, and the correction

Both are recorded in place in the affected documents rather than silently fixed.

| Claim as first written | Correct measurement | Why it was wrong | Where corrected |
|---|---|---|---|
| "245 of 542 files have encoding corruption" | **5 of 1,289** non-test TS files (`U+FFFD` or double-encoded) | PowerShell `Get-Content` decoded UTF-8 as the ANSI code page, so every em dash looked like mojibake; the auditor trusted the display instead of re-encoding | `PKG-server-01-composition.md` `SRV-C-12`, with the counter-examples (`notifications/index.ts:43` holds a correct `→`; `.gitattributes` is clean) |
| "509 route registrations" | **~300** (278 strict `routes.<method>(`, 297 broad) | the count matched any `.get(`/`.delete(` — including `Map.get`, header reads and mocks | `02-SYSTEMIC-ROOT-CAUSES.md` `RC-7`, with both counting methods stated |

**Consequence for the plan:** Phase 1.5 of [06](06-REMEDIATION-PLAN.md) requires `scripts/audit/` so every
"N of M" in these documents is reproducible by a command. Both errors were invisible in review because the
number had no script behind it.

---

## 3. Findings whose severity rests on an unexercised runtime fact

Every package document has a §6 "Not verified". These are the ones where a reader could reasonably
disagree with the severity, with the one-step check that settles each:

| Finding | What was not exercised | One-step check |
|---|---|---|
| `SRV-ID-01` cross-tenant action | no exploit run | mint an org-A admin token, `POST /api/auth/<B-slug>/scope/teams`, expect 403 |
| `SRV-CX-01` preview forgery | no cookie forged | sign a cookie with the literal fallback, call `GET /api/edge/schema/:site` with it |
| `EXT-01` remote code | no malicious pack loaded | register a remote returning a component that reads `sessionStorage`, load the admin |
| `WRK-02` caller-chosen org | depends on deployed ingress precedence | send a request with a foreign org slug to `/api/auth/<slug>/…` through the real edge |
| `SRV-CM-03` lost delivery | no crash induced | kill the outbound worker between `insert` and `queue.add`; assert the reconciler (absent today) |
| `SRV-EX-04` double advance | no two-replica run | run two API replicas, force a 30 s step, observe the lease reclaim |
| `SRV-DO-01` read-path DELETE | query timing not measured | run 10k `GET /api/edge/schema` with expired decisions and measure the delete duration |
| `CLI-05` storefront ships admin | no bundle built | build the storefront entry and inspect the chunk for `admin/` modules |

---

## 4. What this log is not

It is not a second audit. Twenty-three findings were re-read; the rest rest on their auditor's citations,
which is why each package document carries `path:line` for every claim and a §6 list of what that auditor
could not prove. If a finding matters to a decision, the check is in this table or in that §6 — run it
before acting on the number rather than the mechanism.
