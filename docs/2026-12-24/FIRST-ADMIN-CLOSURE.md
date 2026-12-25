# FIRST-ADMIN-CLOSURE — B1 RFC: first-admin invitation and tenant project-role grants

**Run:** `2026-12-24-first-admin-invite` · 2026-12-24 18:20 – 2026-12-25 04:15 EST
**RFC:** [RFC-FIRST-ADMIN-INVITATION-AND-TENANT-ROLE-GRANTS.md](RFC-FIRST-ADMIN-INVITATION-AND-TENANT-ROLE-GRANTS.md) (Option A only)
**Plan:** [FIRST-ADMIN-LANE-PLAN.md](FIRST-ADMIN-LANE-PLAN.md)
**Walk:** [WALK-FIRST-ADMIN-INVITATION.md](WALK-FIRST-ADMIN-INVITATION.md) · evidence [walk-evidence/](walk-evidence/)
**Contract:** [AGENT-OPERATING-CONTRACT.md](../AGENT-OPERATING-CONTRACT.md)
**State snapshot:** [run-state-snapshots/2026-12-24-first-admin-invite-close.json](../progress/run-state-snapshots/2026-12-24-first-admin-invite-close.json)
**Final B1 code head on `main`/`origin/main`:** `eb7254c2`; closure docs commit `274e0a28`; this L92 hand-back note commit follows.
**Lane tags (local):** `l89-merged` (`3fb04b39`), `l90-merged` (`c3aadf51`), `l91-merged` (`039d50a9`); isolated B1 tags `b1-isolated-final` (`f55eb7b6`), `b1-final-walk` (`a728fcae`) in L65.

## Outcome

**B1 is delivered end to end** under Option A: first admins/invitees are created **ACTIVE** at invite with a one-time in-memory bootstrap password, the tenant project grant always carries the full tenant role catalog, the invitee holds `ORG_OWNER` + first-admin project roles, and the invitee receives a Noname-branded `returnCode` set-password link through the existing `/login` reset route (primary path lands `/admin`). Forgot password and Team invites use the same `returnCode` + Noname mail mechanism; signup owners get the same set-password mail. Existing legacy `INITIAL` first admins and narrow tenant grants are repaired only by an explicit, audited, idempotent `pnpm platform:repair-first-admins` command (dry-run default). No new route, table, token or state machine was introduced, ZITADEL SMTP is not used, and the request path never silently deletes or rewrites a legacy account.

All three lanes were implemented, dual-reviewed (Standards + Spec/DDD) with delta re-review, merged sequentially, and exercised by a live walk W0–W7 on remote k3s infra + a real Chromium (DSH sidebar) against the dev stack. The walk exposed two real defects in the merged code and one in the repair scope; all three were fixed at root cause with tests, pushed, and re-verified (W2, W5b).

## Lanes, merges, reviews

| Lane | Scope | Final code | Merge / tag | Reviews |
|---|---|---|---|---|
| **L89** | Tenant project-role catalog; union/readback grant maintenance; ACTIVE first admin + `ORG_OWNER` + `admin`/`commerce:operator`; typed INITIAL refusal naming repair; `returnCode` set-password issuer | `118db7a4` (code `49e7cee5`) | `3fb04b39` `l89-merged`; worktree L62 | Standards + Spec/DDD PASS WITH FIXES (no P0/P1) → delta PASS on `118db7a4`; P0 encoding gate `b9a630ee`; residuals in L89.md |
| **L90** | `returnCode` set-password/reset link + branded Noname mail for platform invite/resend, signup owner, Team invite and Forgot password; org-scoped email→id lookup fix (kernel auth/ZITADEL + user-directory); cross-org conflict typed; `emailQueued` semantics; no chosen password in deliveries | `2fa2073b` (code `e1254b21`) | `c3aadf51` `l90-merged`; worktree L64 | Standards + Spec/DDD PASS WITH FIXES (no P0/P1) → delta PASS on `2efc6d13` |
| **L91** | `platform:repair-first-admins` CLI (grant expand + legacy INITIAL owner conversion; dry-run default; `--grants-only`/`--initial-only`; truthful org audit; lazy mail; pre-delete INITIAL re-read; typed stale-error predicate; truncation guards) | `fa768035` (code `a94d9dee`; feat `9382cc9c`; typing `cc54e620`) | `039d50a9` `l91-merged`; worktree L65 | Standards (`review-l91-standards`) + Spec/DDD (`review-l91-spec`) PASS WITH FIXES on `81eeff1b` (no P0/P1) → delta **PASS** on `fa768035` (only P3 notes) |

L91 implementation was written by the lead after three subagent dispatches hit provider `RATE_LIMIT 429`; independent reviews were done by two separate reviewer subagents. Ledgers: [L89.md](../progress/L89.md), [L90.md](../progress/L90.md), [L91.md](../progress/L91.md); coordinator: [coordinator.md](../progress/coordinator.md); run scratch review reports were removed at cleanup (PASS verdicts and findings are recorded here and in L91.md).

## Post-merge / walk fixes (all pushed to `main`)

| Commit | Fix | Why / discovery |
|---|---|---|
| `91fbdbaf` (also `94faea49` isolated) | `repair.ts` raw `throw new Error` → typed `ContractError` | full `pnpm verify` failed the `error-taxonomy` ratchet (raw throws 3 > max 1); fixed at root cause, `error-taxonomy` 4/4 |
| `01331151` (also `a728fcae` isolated) | One-time bootstrap password always satisfies ZITADEL complexity (`${base64url}Aa1!`) | W2 signup owner invite 400 `Password must contain symbol` (base64url draw can lack an accepted symbol); flaky before, now deterministic; D-032 |
| `d07e5c19` | `ensureEvalAccount` reuses an existing machine user via the real `machine` field (not non-existent `aggregate`) | W5b reused legacy org `eval_account` 409 "User already exists"; run stayed `failed`; D-031 |
| `a4b260d4` | Repair treats the tenant that owns the configured project as grant-complete (no read/write/final truth-up) | W5b apply failed on demo `yogastore`: ZITADEL rejects granting a project to its own org (`Project Grant is invalid`); D-033 |
| `eb7254c2` | Biome formatting of the two repair files | `pnpm verify` failed `biome check` before tests; formatting only |

These four small walk/gate fixes were covered by targeted tests (83 tests in repair+zitadel+adapters at the last run), typecheck 0, biome 0, and the live re-walks; they were not sent through the full dual-review cycle again (recorded honestly). The walk exposed the D-034 welcome-notification boundary (pre-existing, not fixed; owner+target in discoveries).

## Final gates

### Final merged main (`eb7254c2` + closure docs), run from the main worktree

- `pnpm verify`: **exit 0** — contracts 436 routes / 413 responders / 342 validated / 71 unvalidated, wire-named 0; biome 2963 files clean; `-r typecheck` all packages Done; deploy checks pass; vitest **1131 test files passed / 31 skipped (1162)**, **8359 tests passed / 133 skipped (8492)**, 0 failures / 0 unhandled errors (1152.5 s). Log: `main-final-gates-v2.log` (removed at cleanup; counts here).
- `pnpm -r build`: **exit 0** — browser-sdk, cli, workers and client (rspack compiled with 2 warnings) built.
- `pnpm check:surface`: **exit 0** — `surface ok (1783 files scanned)`.

### Earlier full runs on the isolated B1 revision (clean L65, no L92 WIP)

| Revision | `pnpm verify` | Build | Surface | Notes |
|---|---|---|---|---|
| `f55eb7b6` | **1** — 2 failures | **0** | **0** (1783) | Real: `error-taxonomy` raw throws 3 > 1 (fixed `91fbdbaf`); `route-contracts` 15 s scan timed out under concurrent suite load (passes alone 1.1 s). Everything before tests green (contracts 436/413/342/71, biome, `-r typecheck`, deploy checks) |
| `94faea49` | **1** — **all tests passed** (1130 files, 8342 passed / 133 skipped), 1 unhandled vitest worker-start timeout (`team.test.ts`, `Timeout waiting for worker to respond`) under concurrent L92 full-suite load; flake, not a test failure | **0** | **0** (1782) | Everything before tests green; `error-taxonomy` 4/4 and `route-contracts` 10/10 alone; 107-test L91 suite green |

### Per-merge / lane evidence

- **L89 merge `3fb04b39`:** touched vitest 82 passed/2 skipped; contracts 436/413/342/71; surface 1768; biome 2945; `-r typecheck` 0.
- **L90 merge `c3aadf51`:** suites 95 passed/5 skipped, broad 819 passed/14 skipped; typecheck 0; contracts 436/413/342/71; surface 1779; biome 2956; real-Postgres DB-enabled suite `signup/flow.integration.test.ts` 6/6 and `provisioning/service.integration.test.ts` 2/2 on merged head.
- **L91 (pre-merge `fa768035`):** repair+adapters 34 passed; combined 5 files 107 passed; server typecheck 0; `typecheck:test` 587 red baseline with **0 diagnostics in repair files**; contracts 436/413/342/71; surface 1782; biome 5 files 0; strict tsc on `.mts` 0; CLI smoke `--help` 0 / `--applyy` 2 / conflicting narrow 2; parent-failing proof against `c3aadf51` 2 files/6 tests failed (`Cannot find module './repair'` + missing adapters).
- **Walk-fix verification (`eb7254c2`):** `repair.test.ts` 30, `zitadel.test.ts` 47, `repair-adapters.test.ts` 6 = **83 passed**; server typecheck 0; biome 5 files 0; strict tsc on `scripts/repair-first-admins.mts` 0; `error-taxonomy` 4/4.

## Fresh reset + seed and live walk

- **Isolated B1 checkout (L65 @ `94faea49`/`a728fcae`):** reset → **27 migrations / 98 tables** (`admin_user_preferences`, no `user_preferences`); `init:platform-accounts`; `seed:demo` (yogastore directory + layouts + LLM); `seed:admin-registry` **32 panels / 39 routes**; `seed:admin-language` **2 packs**; idempotent reruns. W1 15/15 + browser reset/login/`/admin` (+2 check) before the stack was lost to the concurrent reset. Evidence `fresh-reset-seed.txt`.
- **Merged main shared stack (after L92 reset to 28 migrations, 98 tables, `user_preferences`):** seeds present; `seed:demo` platform step already completed by L92; L92 seeded demo + registry **31 panels / 38 routes** + 2 language packs; B1's idempotent re-seed kept panels unchanged=31 and routes updated 23/unchanged 15 (=38); W1–W7 ran with unique tenants `b1on-qegav`, `b1sg-qegav`, `walk-fr3`; `yogastore` untouched. Evidence `main-shared-reset-seed.txt`.
- **W0–W7 results** are in [WALK-FIRST-ADMIN-INVITATION.md](WALK-FIRST-ADMIN-INVITATION.md): W1 15+2, W2 owner flow (14 harness checks + resumed edge 200/schema 200 + browser `w2-check` 2/2), W3 invite/limited nav (+welcome boundary), W4 4+2, W5 11 + browser full nav, W5b create 7 + dry-run 4 + after 7 + browser + second apply exit 0 + second 4, W6 10, W7 5. Real-browser evidence in `walk-evidence/` screenshots; CLI outputs quoted/archived.

## Shared-worktree incident and isolation (honest record)

- The main worktree was shared with an active L92 “My account” session (uncommitted WIP, later commits `cb22631c`, `84e2f876`, `9c9bc09e`, `e4836ad3`, `a9dc9443`). B1 never edited/staged L92 files.
- **Accident:** at ~00:43 B1's docs commit `be7cd542` (`git add coordinator.md; git commit`) also committed **5 L92 staged renames** from the shared git index (`AdminLanguageForm→DisplayLanguageForm`, `admin-language→user-preferences` in actions/documents/tests + test). Main at `039d50a9` was therefore inconsistent until L92's `cb22631c` completed the rename; the L92 session's remaining work was uncommitted at the time. B1 did not revert or rewrite L92's work; after their commit, main is consistent and B1's next commits used `git commit --only <paths>` (`91fbdbaf`, `01331151`, `d07e5c19`, `a4b260d4`, `eb7254c2`). Recorded D-035.
- **Final gates/isolated walk:** because main carried L92 WIP, L65 was retargeted to a clean B1-only revision (`08fa3ea2` + L91 merge + taxonomy fix = `f55eb7b6`/`94faea49`/`a728fcae`), with ignored runtime files copied. That isolated stack failed on host-specific `Access denied` writing wrangler temp (fixed by junctioning `packages/workers/.wrangler` to a fresh dir under main scratch; copied main KV state broke `KV.delete` so fresh state was used), then died at ~03:18 when L92 reset the shared DB to 28 migrations and started the main stack. B1 coordinated with the L92 session by message, did not reset/fight the stack, and finished W1–W7 on merged main (`01331151`→`a4b260d4`), then released DB/stack to L92. L92's closure snapshot `2026-12-25-l92-close.json` is present.
- **L92 hand-back confirmation (04:33):** the L92 coordinator replied that L92 was **already complete and live-verified** before my release note arrived (~03:33 browser walk on tenant admin, non-admin editor and platform operator; code verified at `9c9bc09e`; docs/snapshots pushed through `a9dc9443` = its commits + my `01331151`; its full gates green: verify 1131 files/8356 tests, build, surface). L92 seeded demo + admin registry **31 panels / 38 routes** + 2 language packs; it needs **no DB/stack hand-back**, will not touch DB/stack, and left L92's archived state at `2026-12-25-l92-close.json`. B1 therefore left the DB at the **28-migration L92 tree** with both runs' walk rows (B1 tenants `b1on-qegav`, `b1sg-qegav`, `walk-fr3`, plus its own L92 rows) and the main-worktree stack running (`:3300/:8787/:5173`); no reset to B1's 27-migration tree and no stack stop was needed or done.
- **Stack provenance / hot reload (L92 follow-up, 04:36):** L92 noted the running main stack had been started from main `e4836ad3`, before B1's `01331151`. No manual restart was needed or performed: the API runs under `tsx watch` and reloaded each B1 server fix on the running stack, proven by the walk transitions — W2 signup owner (invite step done + set-password mail) passed after `01331151`; W5b `eval_account` passed after `d07e5c19`; W5b second apply passed with `complete (tenant owns the project)` after `a4b260d4`; `eb7254c2` was formatting only. Edge worker code was unchanged by B1 fixes; the client dev server recompiled. Final main gates were run from source at `eb7254c2` regardless, so the green gate evidence does not depend on a long-lived process.
- **Other shared trap:** `oidc.json` is a gitignored generated client artefact absent from a fresh worktree (tenant login failed until copied); Node `fetch` drops a caller `Host` header (walk helper uses `node:http`); `seed:demo` platform step skipped when the concurrent run already completed it. These are recorded in WALK/evidence and were not code defects.

## Residuals / follow-ups (owner + target)

From [L91.md](../progress/L91.md) (full list with owner/target):
1. Delete→invite partial failure (operator re-invite recovers; no automatic ID/ACTIVE recreation) — coordinator follow-up if observed live.
2. Read→delete TOCTOU (ZITADEL has no conditional delete) — platform follow-up when available.
3. Members search truncation threshold unverified / directory 100k & INITIAL 50-page bounds fail-closed — coordinator/L91 on large org.
4. Tenant scope = `tenant_directory` rows (orgs without a row not listed) — coordinator.
5. Mail enqueue uses null credential resolver (worker resolves provider at send); dev queued→relay failed, link retained — follow-up if provider-label consumers appear.
6. Audit action naming `auth.first_admin.repaired` even when mail failed (`mailQueued:false`, platform `repair_failed`) — follow-up if consumers treat action as success.
7. Email-less INITIAL rows dropped — follow-up if observed.
8. No concurrency guard (two simultaneous applies / repair racing re-invite) — operator runbook; lock if automated.
9. Duplicated first-admin role/credential mapping (service/routes/CLI) — extract shared helper if a third path appears.
10. Composition not automated (CLI composition covered by unit fakes + live W5b only) — add composition test with next change.
11. Members endpoint ignores limit/offset (guarded by `totalResult > rows`) — documented.
12. `.mts` outside root tsconfig / no root tsc gate — platform follow-up.

L91 delta P3s (reports removed at cleanup; recorded here): **D1** partial audit write — platform row `ok:true` may persist if a tenant row write then fails (platform `conversions` facts true; no false `repair_failed`/conversion flip) → target: document or reorder; **D2/D3/N1/N3** `--initial-only` grant truth-up only on converted candidates and dry-run per-candidate record re-read `.catch` can mislabel no-record → target: gate truth-up on any candidate processed, reuse discovery record; **D4/N5** "superseded" wording vs conservative `ok:false` → align; **N2** lazy mail misconfig defers `STORE_ORIGIN_TEMPLATE` failure until after delete+invite → preflight `links()` when apply has candidates; **N4** org-level stale-error clear after a later candidate succeeds → clear only when no candidate failed; **N6** missing direct tests for INITIAL 50-page throw / directory 100k / dry-run no-record suffix; **N7** partial audit write; **N8** full INITIAL re-scan per candidate cost; **N9** residual owner wording / typecheck baseline counts. All non-blocking; owner coordinator, target next repair/CLI touch or a dedicated L91 follow-up.

Walk boundary **D-034** (open): fresh platform-provisioned tenants have no published `welcome` `notification_email` template (seed:demo seeds templates only for the demo tenant); Team-invite welcome fails open; set-password mail unaffected. Owner: coordinator; target: seed notification_email templates during tenant provisioning (or make welcome-template presence an explicit product/config decision). Recorded in [discoveries.md](../progress/discoveries.md) D-031–D-035.

## Cleanup, snapshot, retention

- State snapshot: `docs/progress/run-state-snapshots/2026-12-24-first-admin-invite-close.json` (copied from `.dsh/runs/2026-12-24-first-admin-invite/state.json`; run state marked complete, no building lanes).
- Scratch/run dirs for this run removed after closure (walk harness, old probe files, review reports, gate logs; key outputs preserved in `walk-evidence/` and quoted in WALK/L91).
- L65 copied runtime files removed (`.env`, `zitadel_keys/`, `packages/workers/.dev.vars`, generated `packages/client/public/oidc.json`, `.wrangler` junction and target); L65 worktree/branches/tags kept per worktree-reuse rule.
- Shared DB/stack released to L92; L92 confirmed complete and no hand-back needed; DB left at the 28-migration L92 tree with both runs' rows and the main stack running (`:3300/:8787/:5173`); no reset to 27. No `.env` secrets printed or committed.
- Commits pushed: `main`/`origin/main` at `eb7254c2` + this closure commit (including WALK, closure, WALKS/README/LOCALE closure/discoveries updates, evidence, snapshot); tags `l89-merged`, `l90-merged`, `l91-merged`, `b1-isolated-final`, `b1-final-walk` local (pushed if possible; tags are optional pointers).

## Resume / next action

**Run complete.** No building lanes. For any follow-up: start from the closure commit on `origin/main`; L91 residuals + D-034 are the queued follow-ups (owner coordinator; targets above). The B1 walk evidence is self-contained in `docs/2026-12-24/walk-evidence/`; the shared dev DB now belongs to L92's walk (28-migration tree). Do not reuse the isolated L65 stack against the 28-migration DB (it expects 27 migrations / `admin_user_preferences`); use main for current work.
