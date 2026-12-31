# L170 — encrypted-cookie login and tenant-domain docs

**State:** docs commit + two base-repair commits complete on the lane branch; not merged and not pushed — awaiting lead-service merge
**Branch / SHA:** lane/L170-login-docs @ this third commit (docs commit `9d012f62`; base repair `16eaee3d`; base origin/main `9d303c1981bafee3c84c751b0e6650d02d9cea84`; worktree `C:\Workspace\noname-lane-L62`; shared tasks `task-1`, `task-3`, `task-6`)
**Wave:** docs-only follow-up to the owner session decision (2026-12-31), plus minimal base repairs exposed by the merge gate
**Owns:** `docs/2026-12-31/ADR-ENCRYPTED-COOKIE-SESSION.md`, `docs/2026-12-31/LOGIN-SESSION-FIX.md`, `docs/2026-12-31/TENANT-DOMAIN-TOPOLOGY.md`, `docs/research/2026-12-31-tenant-code-isolation-shopify.md`, `docs/progress/L170-login-docs.md`; base-repair commit only: `packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx`, `packages/server/src/domains/llm/adapters/postgres.ts`, `packages/server/src/domains/llm/service.test.ts`, `scripts/README.md`; guard false-positive repair only: `packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx`
**Updated:** 2026-12-31T16:46:48Z

## Done

- Landed the three owner-approved docs from the primary checkout's untracked `docs/2026-12-31/`:
  `ADR-ENCRYPTED-COOKIE-SESSION.md`, `LOGIN-SESSION-FIX.md`, `TENANT-DOMAIN-TOPOLOGY.md`.
- Landed the linked research note `docs/research/2026-12-31-tenant-code-isolation-shopify.md`
  (all three docs cite it; the lead extended `task-1` write scope at revision 3 so the relative links resolve).
- ADR and login docs updated with the owner-approved placement refinement:
  - **auth origin** creates the encrypted session cookie at completed login (it has just exchanged the
    authorization code and holds the fresh token pair);
  - **edge** is the sole decrypt/refresh/reissue owner for every later request; no other component decrypts or
    refreshes the cookie, and the auth origin never refreshes after login;
  - both use **one shared runtime-neutral codec** and the **same configured key ring** so a login-minted cookie
    verifies at the edge and reissued cookies verify there;
  - old “single token handler owns decrypt/refresh and cookie writes / configure placement once (edge BFF or
    API origin)” wording replaced; server/BFF references in the flow aligned to auth origin vs edge;
  - login doc gains a Shared codec contract bullet and acceptance test 9 for the split ownership.
- Owner decision unchanged: encrypted cookie everywhere, no server-side session store; host/origin separation
  and tenant-code isolation deferred. Status kept design/owner-approved, **not implemented**:
  ADR `accepted (owner-approved) — design only, not implemented`; login `owner-approved design / not implemented`;
  topology `owner-approved direction; not implemented`.
- Docs commit: no product code, package files, host/DNS/TLS changes, or other lanes' progress touched.
- Checks: see table below (link check + repo docs-site check plus a pristine-copy diff review).
- Base repair (`task-3`, second commit on the lane; the lead-service merge gate for the docs lane failed on base
  `bun run lint` and `bun run format:check`): removed the four pre-existing lint problems and one warning in
  unrelated LLM files with no behavior or test weakening — `PlatformLlmAdmin.tsx`: unused `providerModelChoices`
  import, unused `providerAvailableIds` Set, unused `eslint-disable-next-line react-hooks/exhaustive-deps` at the
  test-result effect (the directive at the test-request effect stays, it is used); `postgres.ts`: unused
  `rawRows` helper and its comment (no callers; grep matched only the definition); `service.test.ts`: dropped
  the unused `const retried =` binding while keeping the awaited `refreshModels` call and all assertions;
  `scripts/README.md`: repo formatter only (re-padded two markdown table cells in the `gate-verify.mjs` and
  `run-gate-tests.mjs` rows — whitespace only).
- Guard false-positive repair (`task-6`, third commit): the merge gate's affected test
  `packages/client/src/no-hardcoded-copy.test.ts > has no hardcoded copy site in client TSX` failed on pre-existing
  `PlatformLlmAdmin.tsx` line 2464 (`OrgOverrideForm`): `new Date(credential.expiresAt).getTime() > Date.now()`
  followed by `return (` + JSX `<label` triggered the guard's `/>\s*[A-Z].../` JSX-copy regex (`jsx: 1` false
  positive). Swapped the operands to the behavior-equivalent
  `(!credential.expiresAt || Date.now() < new Date(credential.expiresAt).getTime())`; every other token on the
  file is unchanged. The guard and its regex were not edited.

## In flight

- Nothing lane-side. All three commits on `lane/L170-login-docs` are ready for the lead-service merge request.

## Next

1. Integrator submits a lead-service merge request for `lane/L170-login-docs` and does not push/merge from the
   lane. The docs commit is docs-only (contract §3 needs no review unless the owner asks); the two base-repair
   commits are minimal lint/format/guard unblocks of pre-existing base code and should be treated as gate unblock,
   not new product scope (integrator to decide review per the service's merge policy).
2. If the docs or repaired files change before merge, re-run the scoped checks from the worktree root (table
   below): link check, `bun run docs:check`, scoped lint, scoped fmt check, targeted rollback test, hardcoded-copy
   guard test.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Cookie write ownership placement | (A) one component owns decrypt/refresh **and** cookie writes, placed at edge BFF **or** API origin, not both (previous wording); (B) API origin owns all cookie writes including login; (C) auth origin creates the cookie at completed login, edge is the sole decrypt/refresh/reissue owner, both share one runtime-neutral codec and the same configured key ring. Precedent: Auth.js JWT session strategy (encrypted `HttpOnly` cookie); OAuth 2.0 for Browser-Based Apps / RFC 10017 BFF token handling. | **C** (owner-approved placement refinement) | The auth origin has just exchanged the code and holds the fresh token pair when it completes the login response, so it creates the cookie there; the edge is the single request-path handler, so no second component can race ZITADEL refresh-token rotation; one codec + one key ring keeps a single cookie format and avoids two sources of truth (contract §1). | Revert this docs commit; the owner decision (encrypted cookie everywhere, no server-side session store; host/tenant split deferred) is unchanged. |
| 2026-12-31 | Include the linked research note | (A) land only the three `docs/2026-12-31/` docs and leave `../research/2026-12-31-tenant-code-isolation-shopify.md` absent in the worktree (dead relative links); (B) also copy the untracked owner research note all three docs cite. | **B** | Relative links must resolve inside the worktree; lead approved adding it to `task-1` write scope (revision 3) and to keep only the three docs plus that research note. | Remove the file and its links — not acceptable (dead links), so rollback means reverting the whole docs commit. |
| 2026-12-31 | Base repair for pre-existing merge-gate lint/format failures | (A) underscore-silence unused bindings and keep dead code; (B) delete the dead symbols at root cause, drop only the unused binding while keeping the awaited call + assertions, and run the repo formatter on `scripts/README.md`; (C) leave the base failures for the integrator. | **B** (`task-3`, rev 3) | Dead-code removal is the root-cause fix (contract §1); no compatibility layer or behavior/test weakening. The lead explicitly added `scripts/README.md` to the `task-3` write scope after the format gate also failed on base; formatter changed table-cell whitespace only. | Revert the base-repair commit only; the docs commit is independent. |
| 2026-12-31 | Hardcoded-copy guard false positive at `PlatformLlmAdmin.tsx:2464` | (A) edit/weaken the guard regex — forbidden; (B) break the regex adjacency with a comment or formatting artifact; (C) swap the comparison operands (`getTime() > Date.now()` → `Date.now() < getTime()`), which removes the `>` before the JSX text while preserving exact semantics. | **C** (`task-6`, rev 2) | Smallest behavior-equivalent source change: strict `<` and `>` on numbers are identical, `!credential.expiresAt ||` short-circuit is unchanged, and the zero-tolerance guard stays untouched. | Revert the third commit only; prior commits are independent. |

## Checks

| Check | Command (lane worktree root) | Exit | Counts |
|---|---|---|---|
| Docs-site check | `bun run docs:check` | 0 | 60 pages, 0 errors, 49 pre-existing staleness warnings, 51 notes; this script scans `apps/docs/docs` only, not the dated docs |
| Relative-link + anchor check over the four landed docs | `bun .dsh/scratch/L170/link-check.mjs` | 0 | `files=4 relativeLinks=46 anchored=2 localAnchors=0 external=59` · `RESULT PASS` |
| Markdown linter | n/a | — | No markdownlint/link-check binary in lane `node_modules/.bin`; a scratch check was written under ignored `.dsh/scratch/L170/` (fails on missing target, escape outside worktree, missing anchored heading slug, unbalanced fence, missing trailing newline) |
| Diff vs pristine owner copies | `git diff --no-index --stat -- <pristine> <lane>` for ADR/login | 1 (expected: files differ) | ADR 7 insertions / 7 deletions; login 17 insertions / 15 deletions; only status wording + placement refinement |
| Scoped lint, baseline before repair | `bun lint --no-script packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx packages/server/src/domains/llm/adapters/postgres.ts packages/server/src/domains/llm/service.test.ts` | 1 | 5 problems (4 errors, 1 warning): unused `providerModelChoices` (`PlatformLlmAdmin.tsx:56`), unused `providerAvailableIds` (`PlatformLlmAdmin.tsx:347`), unused `eslint-disable-next-line` at test-result effect (`PlatformLlmAdmin.tsx:1132`), unused `rawRows` (`postgres.ts:73`), unused `retried` (`service.test.ts:2610`) |
| Scoped lint, after repair | same command | 0 | No problems in 3 files |
| Scoped format check, after repair | `bun fmt --no-script --check packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx packages/server/src/domains/llm/adapters/postgres.ts packages/server/src/domains/llm/service.test.ts scripts/README.md` | 0 | All 4 files are formatted |
| Repo formatter on `scripts/README.md` | `bun fmt --no-script scripts/README.md` | 0 | Formatted 1 file, 0 unchanged; diff is whitespace-only re-padding of two table cells |
| Targeted rollback test | `bun --no-env-file test packages/server/src/domains/llm/service.test.ts -t "injected apply failure"` | 0 | 1 pass, 0 fail, 6 `expect()` calls; 80 filtered out |
| Hardcoded-copy guard, baseline before swap | `bun --no-env-file test packages/client/src/no-hardcoded-copy.test.ts` | 1 | 1 pass, 1 fail: `PlatformLlmAdmin.tsx` reported `{ accessible: 0, jsx: 1, placeholder: 0 }` (pre-existing false positive) |
| Hardcoded-copy guard, after swap | same command | 0 | 2 pass, 0 fail, 2 `expect()` calls |
| Scoped lint after swap | `bun lint --no-script packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx` | 0 | No problems in 1 file |
| Scoped format check after swap | `bun fmt --no-script --check packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx` | 0 | 1 file is formatted |
| Client package typecheck (optional) | `bun run --filter @noname/client typecheck` | 1 | 3 pre-existing errors in unrelated `llm-admin-widgets.tsx` (`@tanstack/react-virtual` not installed in this worktree; TS2307 + 2×TS7006); `PlatformLlmAdmin.tsx` is not in the error list |

## Evidence

- Base `origin/main` = `9d303c1981bafee3c84c751b0e6650d02d9cea84`; lane branch `lane/L170-login-docs` has three
  commits on top of it: docs commit `9d012f62` (`docs: record encrypted-cookie login and tenant domain plans`,
  5 files / 516 insertions); base repair 1 `16eaee3d` (`fix(llm): remove unused symbols blocking the merge gate`,
  parent `9d012f62`, 4 files + this progress file); and base repair 2
  (`fix(llm): avoid hardcoded-copy guard false positive`, parent `16eaee3d`, `PlatformLlmAdmin.tsx` 1-line swap +
  this progress file). Neither prior commit was amended.
- `TENANT-DOMAIN-TOPOLOGY.md` and the research note are byte-identical to the owner-approved copies in
  `C:\Workspace\noname`: SHA256 `6B318F077B6F55BA37EAEF5F1EF8323C71C060135EF767B104DA1E89F94E4169` and
  `D8B8CF4A8115A4B4EFC9F50349A77007FB11C2FB0F84AD7C0474597D28B5D68F`.
- ADR/login edits are confined to: status line clarity, auth-origin/edge ownership wording, shared
  runtime-neutral codec + same configured key ring, edge-only refresh/logout/clear endpoint wording, and the new
  acceptance test 9. Owner decision (encrypted cookie everywhere, no server-side store; host/tenant split
  deferred) is unchanged. Nothing is claimed implemented.
- Docs commit: no merge, no push, no product-code or package-file edits. Base-repair commit: only the four
  authorized files above + this progress file; no merge and no push.
- Base-repair evidence: the lead-service merge gate failed full `bun run lint` on four pre-existing base errors
  in unrelated LLM files and `bun run format:check` on `scripts/README.md`; the lane fixed exactly those in the
  second commit (files listed under Owns/Checks) and touched no other files. No behavior, assertion, or test
  expectation changed; the rollback test reproduces 1 pass / 0 fail with its 6 assertions. `DocumentHistoryPanel`
  warning was not touched and is not in the scoped lint output.
- Guard-repair evidence: the merge gate's affected guard test failed before the swap (`PlatformLlmAdmin.tsx`
  `jsx: 1`, false positive) and passes after it (2 pass / 0 fail); diff is exactly one line at
  `PlatformLlmAdmin.tsx:2464` (`new Date(credential.expiresAt).getTime() > Date.now()` →
  `Date.now() < new Date(credential.expiresAt).getTime()`), with `credential.status === "active" &&` and the
  `!credential.expiresAt ||` short-circuit unchanged. Guard helper/test untouched; only
  `PlatformLlmAdmin.tsx` + this progress file changed in the third commit. Client package typecheck was attempted
  and fails on 3 pre-existing errors in `llm-admin-widgets.tsx` due to `@tanstack/react-virtual` not being
  installed in this worktree — unrelated to this change and not fixed here (lane scope).
- Incident, no net effect: the first `apply_patch` call resolved its relative paths against the session cwd
  (`C:\Workspace\noname`, the primary checkout) instead of the lane, editing the two untracked copies there.
  Both were restored immediately from the pristine lane copies before any other change; SHA256 of the restored
  primary copies matches the pristine lane copies (`46F939C6A062221BFB8FB02060CC2CDD7D08BFA4DFF3340E48C8997A96A3DE43`
  for the ADR, `F5E86AC2C5DCE25E004B6514A30B568C5CDFB3EC77C0A11A9AE50A25906BCD4B` for the login doc), and
  `git -C C:\Workspace\noname diff --stat -- docs/2026-12-31 docs/research` is empty with the files still
  untracked. Later edits were written to the lane by absolute path.

## Blockers

- None lane-side. Implementation of the session change, host/tenant separation and tenant-code isolation are
  deferred owner decisions, not lane residuals.

## Resume here

> Starting SHA `9d303c19`; docs commit `9d012f62`; base repair 1 `16eaee3d`; lane HEAD is the guard false-positive
> repair commit on `lane/L170-login-docs` (parent `16eaee3d`). Next action: the integrator submits the
> lead-service merge request for this branch — `bun run lead request --kind merge --payload
> '{"branch":"lane/L170-login-docs"}'` — and the service merges/pushes; the lane does not merge or push. Re-run
> checks from `C:\Workspace\noname-lane-L62`:
> `bun --no-env-file test packages/client/src/no-hardcoded-copy.test.ts` → exit 0 (2 pass);
> `bun lint --no-script packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx
> packages/server/src/domains/llm/adapters/postgres.ts packages/server/src/domains/llm/service.test.ts` → exit 0;
> `bun fmt --no-script --check packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx
> packages/server/src/domains/llm/adapters/postgres.ts packages/server/src/domains/llm/service.test.ts
> scripts/README.md` → exit 0; `bun .dsh/scratch/L170/link-check.mjs` → `RESULT PASS`; `bun run docs:check` →
> exit 0. No remaining lane work; release the lane worktree/slot after the merge is done.
