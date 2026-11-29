# Session report — audit remediation (2026-11-29)

> Scope: the 2026-11-26 code-audit pack (190 findings) and the 2026-11-27 plan, against `C:\Workspace\noname`.
> Live status: [AUDIT-STATUS.json](AUDIT-STATUS.json) → generated register
> [AUDIT-190-RECONCILIATION.md](AUDIT-190-RECONCILIATION.md). This report is a narrative index, not a
> second source of truth: if it disagrees with the register, the register wins.

## Headline

- The pack is **fully reconciled**: all 190 findings verified against today's code (0 unverified).
- **30 fixed**, **24 partial**, **136 open** — every row carries `file:line` evidence.
- **The safety blockers are still open** (`SRV-ID-02` tuple ids, `WRK-01` committed credentials). Their
  fixes need the owner's decisions (§13/§14 in `FINDINGS-STATUS.md`); the run's stop condition stands
  until then.
- 38 commits this phase: 16 code/test changes, the rest reconciliation and documentation. Every code
  commit lists its gates and the tests that fail on its parent.

## Fixed in this phase (30)

| Finding | Commit | What changed |
|---|---|---|
| `SRV-ID-02` (safety) | — | **open** — needs decision §13 |
| `WRK-01` (safety) | — | **open** — needs decision §14 |
| `SRV-DO-05` | `bf8e61f`→`de32b33` | dataset permission enforced at the reports service seam; workflow path fails closed (§16) |
| `SRV-ID-04` | `d1c070d`→`9b8164e` | provider secrets redacted with the real snake_case keys, plus agent/edge paths (partial: storage relocation §17) |
| `VER-02` | `45b0137`→`20ebc7b` | refund commits state before the provider call; ambiguous outcome keeps the revision and key |
| `VER-01` | — | partial (state list corrected, duplication remains) |
| `SRV-ID-06` | `e2ef830` | tenants start `pending`, not `ready` (adapter + migration 0032) |
| `SRV-CX-06` | `c4738bf` | expired-decision delete bounded (LIMIT 200) |
| `SRV-CX-07` | `160583d` | refs resolved in one batched query (base + snapshot) |
| `SRV-CX-08` | `00de278` | one tenant-settings read per request via the cached reader |
| `SRV-DO-06` | `07907e4` | one schema list for migrations/runtime; phantom config entry removed |
| `SRV-CM-09` | `dd28554` | schedule execution lease (migration 0033) |
| `SRV-EX-07` | `dd28554` | sweep limit constant + lease (completed by `SRV-CM-09`) |
| `SRV-ID-09` | `6acfd2e` | ZITADEL errors mapped to safe messages |
| `SRV-CM-10` | `53fd3f4` | Vault read failures fail closed (partial: comms cache) |
| `WRK-08` | `9ce8be1` | JWKS warmed once per isolate |
| `EVAL-04` | `05e7906` | cache key fingerprints the assertion source |
| `EVAL-05` | `cdfbe19` | coverage result when routes are truncated |
| `EVAL-06` | `c5e0402` | eval failures classified and bounded |
| `EVAL-07` | `1e1f6cd` | one gate-result envelope, schema bound to the type |
| `SHD-05` | `1689609` | reserved hosts never resolve to tenants |
| `SHD-03` | `31bee19` | two dead exports deleted |
| `SHD-02` | `8267df1` | client slug via the shared parser (partial: extensions cart) |
| plus S1/S2 rows recorded fixed during reconciliation | see register | `AUTH-01/04`, `DOC-02/03/04`, `BSDK-06`, `WRK-02`, `SRV-C-04`-adjacent rows… |

The register is the authority for the full list; this table is the narrative.

## Partial, with the remainder named (24)

Examples: `SRV-DO-05` (workflow seam, §16), `SRV-ID-04` (secret still stored in content, §17), `VER-01`
(state list duplicated), `SRV-CM-10` (comms credential reads uncached), `SRV-C-11` (reports handler still
module state), `SRV-EX-07`, `SHD-02` (extensions cart), `SRV-CX-02` (ports split, `DocumentStorage` still
one repository). Each row's verification cell names the file that still needs work.

## Parked decisions (owner input required)

| # | Decision | Recommendation |
|---|---|---|
| §13 | Keto tuple ids org-prefixed + migration | (a) org-prefixed |
| §14 | Rotate exposed credentials; env-driven vs rotated literals | rotate, then env-driven |
| §16 | Workflow export permissions | (a) run actor permissions + (b) definition-time check |
| §17 | Provider secret relocation / op history | (a) secrets domain |
| §18 | Purge vs data plane | (a) block serving without deleting data |
| §19 | Retention windows | 90/90/180 days, env-overridable |
| §20 | Bounded event delivery | (a) queue + 202 |
| ①–⑥ | vocabulary, R3 deps, token helper, scope store, type-scoped repos | see `FINDINGS-STATUS.md` |

## Discovered during the work

1. `drizzle.config.ts` referenced `webhooks/inbound-schema.ts`, which does not exist; `drizzle-kit
   generate` tolerated it silently. Removed, guard test added (`SRV-DO-06`).
2. `isOrderInstance` rejected `refund_pending` — a refund could not be confirmed; surfaced while fixing
   `VER-02` (`VER-01`).
3. The auth-provider redactor initially matched camelCase while the data is snake_case — caught by review;
   fixed with real keys and realistic fixtures.
4. Wrangler's dev server crashes internally about every 10 minutes in this environment (no error text,
   WS-related; workers-sdk's own log). Live gate passes after a restart; not application code.
5. One server test file fails intermittently under parallel workers and passes on a sequential rerun;
   recorded as flakiness, not reproduced deterministically.

## How to resume

1. Read `AUDIT-STATUS.json`; pick the next row by severity, or the §15/§17 queue.
2. Change status **only** with evidence, then `node scripts/build-audit-reconciliation.mjs`.
3. One issue per loop: failing test on the parent → fix → scoped gates (`pnpm check`, `pnpm -r typecheck`,
   package tests) → `node scripts/verify-ui.mjs` → `/code-review` → conventional commit → push.
4. Do not run `pnpm install`, do not destroy data, do not force-push. Park decisions instead of guessing.
