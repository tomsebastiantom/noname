# L170 — encrypted-cookie login and tenant-domain docs

**State:** docs-only lane work complete on the lane branch; committed, not merged and not pushed — awaiting lead-service merge
**Branch / SHA:** lane/L170-login-docs @ this commit (base origin/main `9d303c1981bafee3c84c751b0e6650d02d9cea84`; worktree `C:\Workspace\noname-lane-L62`; shared task `task-1`)
**Wave:** docs-only follow-up to the owner session decision (2026-12-31)
**Owns:** `docs/2026-12-31/ADR-ENCRYPTED-COOKIE-SESSION.md`, `docs/2026-12-31/LOGIN-SESSION-FIX.md`, `docs/2026-12-31/TENANT-DOMAIN-TOPOLOGY.md`, `docs/research/2026-12-31-tenant-code-isolation-shopify.md`, `docs/progress/L170-login-docs.md`
**Updated:** 2026-12-31T16:18:01Z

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
- No product code, package files, host/DNS/TLS changes, or other lanes' progress touched.
- Checks: see table below (link check + repo docs-site check plus a pristine-copy diff review).

## In flight

- Nothing lane-side. The commit on `lane/L170-login-docs` is ready for the lead-service merge request.

## Next

1. Integrator submits a lead-service merge request for `lane/L170-login-docs` (docs-only; contract §3 needs no
   review unless the owner asks) and does not push/merge from the lane.
2. If the docs change before merge, re-run the link check for the four docs and `bun run docs:check` from the
   worktree root.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Cookie write ownership placement | (A) one component owns decrypt/refresh **and** cookie writes, placed at edge BFF **or** API origin, not both (previous wording); (B) API origin owns all cookie writes including login; (C) auth origin creates the cookie at completed login, edge is the sole decrypt/refresh/reissue owner, both share one runtime-neutral codec and the same configured key ring. Precedent: Auth.js JWT session strategy (encrypted `HttpOnly` cookie); OAuth 2.0 for Browser-Based Apps / RFC 10017 BFF token handling. | **C** (owner-approved placement refinement) | The auth origin has just exchanged the code and holds the fresh token pair when it completes the login response, so it creates the cookie there; the edge is the single request-path handler, so no second component can race ZITADEL refresh-token rotation; one codec + one key ring keeps a single cookie format and avoids two sources of truth (contract §1). | Revert this docs commit; the owner decision (encrypted cookie everywhere, no server-side session store; host/tenant split deferred) is unchanged. |
| 2026-12-31 | Include the linked research note | (A) land only the three `docs/2026-12-31/` docs and leave `../research/2026-12-31-tenant-code-isolation-shopify.md` absent in the worktree (dead relative links); (B) also copy the untracked owner research note all three docs cite. | **B** | Relative links must resolve inside the worktree; lead approved adding it to `task-1` write scope (revision 3) and to keep only the three docs plus that research note. | Remove the file and its links — not acceptable (dead links), so rollback means reverting the whole docs commit. |

## Checks

| Check | Command (lane worktree root) | Exit | Counts |
|---|---|---|---|
| Docs-site check | `bun run docs:check` | 0 | 60 pages, 0 errors, 49 pre-existing staleness warnings, 51 notes; this script scans `apps/docs/docs` only, not the dated docs |
| Relative-link + anchor check over the four landed docs | `bun .dsh/scratch/L170/link-check.mjs` | 0 | `files=4 relativeLinks=46 anchored=2 localAnchors=0 external=59` · `RESULT PASS` |
| Markdown linter | n/a | — | No markdownlint/link-check binary in lane `node_modules/.bin`; a scratch check was written under ignored `.dsh/scratch/L170/` (fails on missing target, escape outside worktree, missing anchored heading slug, unbalanced fence, missing trailing newline) |
| Diff vs pristine owner copies | `git diff --no-index --stat -- <pristine> <lane>` for ADR/login | 1 (expected: files differ) | ADR 7 insertions / 7 deletions; login 17 insertions / 15 deletions; only status wording + placement refinement |

## Evidence

- Base `origin/main` = `9d303c1981bafee3c84c751b0e6650d02d9cea84`; lane branch `lane/L170-login-docs` has one docs
  commit on top of it (this file is included in that commit).
- `TENANT-DOMAIN-TOPOLOGY.md` and the research note are byte-identical to the owner-approved copies in
  `C:\Workspace\noname`: SHA256 `6B318F077B6F55BA37EAEF5F1EF8323C71C060135EF767B104DA1E89F94E4169` and
  `D8B8CF4A8115A4B4EFC9F50349A77007FB11C2FB0F84AD7C0474597D28B5D68F`.
- ADR/login edits are confined to: status line clarity, auth-origin/edge ownership wording, shared
  runtime-neutral codec + same configured key ring, edge-only refresh/logout/clear endpoint wording, and the new
  acceptance test 9. Owner decision (encrypted cookie everywhere, no server-side store; host/tenant split
  deferred) is unchanged. Nothing is claimed implemented.
- No merge, no push, no product-code or package-file edits.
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

> Branch from `9d303c19`; the lane commit is HEAD of `lane/L170-login-docs` (parent `9d303c19`). Next action:
> the integrator submits the lead-service merge request for this branch — `bun run lead request --kind merge
> --payload '{"branch":"lane/L170-login-docs"}'` — and the service merges/pushes; the lane does not merge or
> push. Re-run checks from `C:\Workspace\noname-lane-L62` if the docs change:
> `bun .dsh/scratch/L170/link-check.mjs` → `RESULT PASS`; `bun run docs:check` → exit 0. No remaining lane work;
> release the lane worktree/slot after the merge is done.
