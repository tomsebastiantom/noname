# L95 — Standards review (round 2)

**Reviewer:** review-l93-standards (signed) · **Date:** 2026-12-25
**Lane:** L95 · **Branch:** `lane/L95-scope-bindings` · **Base:** `5d999e0b` · **Prior partial:** `45684291` · **Pinned commit:** `a123ea62ef5fd4b1e913ffc443bd73b9514702c7`
**Documents read:** [`docs/AGENT-OPERATING-CONTRACT.md`](../AGENT-OPERATING-CONTRACT.md), [`ACCESS-SCOPE-BINDINGS-FIX.md`](./ACCESS-SCOPE-BINDINGS-FIX.md), [`docs/progress/L95.md`](../progress/L95.md), and the full diff `5d999e0b..a123ea62`.
**Scope:** Standards review of the final candidate. No source or test was modified; this file is the only file written.

## Verdict

**PASS WITH FIXES** (P3 only — no P0/P1/P2). The round-1 P0 (slug/colon tenant-prefix bypass) and P1 (permission checks using bare Collection/Document ids) are fixed at root cause, with tests. Three narrow test/dead-code follow-ups and two residual-risk notes remain below.

## Round-1 findings — verification

- **P0 — foreign-prefix slug bypass: fixed.** `packages/server/src/kernel/auth/scoped-id.ts:10-16` now returns an id only when it carries the current org's prefix and throws `ValidationError` for any other colon form; `scope/helpers.ts:68-73` rejects `:` in slugs; `tenant-isolation.test.ts:23-26` pins both. The slug boundary and all four scope write paths therefore cannot target another org's id.
- **P1 — permission checks still unscoped: fixed.** The check path now scopes every Collection/Document id: `kernel/auth/document-edit.ts:16-29`; `domains/auth/http/deny-unless-document-access.ts:45-58,77-81`; `domains/agent/scope.ts:41-76,87-99,122-167` (all callers updated: agent draft service, read/generate capabilities, three tool definitions); `domains/agent/registry-service.ts:96-109,351-380`; `domains/collab/layout-access.ts:35-47`; `domains/collab/richtext-access.ts:43-55`; `documents/http/routes/{content,layout,document-write-guard}.ts` pass `orgId`. The Keto adapter now rejects unscoped `check` objects and unscoped `Team`/`Collection` grant subjects (`adapters/keto/authorization.ts:187-211`).
- **Round-1 P3 — seed coverage/logs:** the new `packages/seeding/src/profiles/platform/keto-tuples.test.ts:22-52` asserts scoped Collection/Team/Document tuple payloads, and `keto-tuples.ts:322-331` now logs scoped ids. Publisher coverage remains (below).

## Findings (P3)

### P3-1 — Publisher bind/unbind and Collection-subject guards remain untested
- The changed `bindCollectionTeamPublishers`/`unbindCollectionTeamPublishers` (`scope/bindings.ts:174-184,207-219`) and `grantTeamPublisher` (`scope/teams.ts:105-113`) still have no assertion of the scoped `Team:<org>:<team>` subject/object. `authorization-service.test.ts` covers editor bind/unbind, the list reader incl. publisher tuples, member reads and agent unbind, not publisher writes.
- The adapter's new `Collection` subject guard (`adapters/keto/authorization.ts:206-210`) has no negative test (only the positive parent fixture was updated to the scoped id). `tenant-isolation.test.ts` covers unscoped Collection/Document objects and unscoped `check`, not unscoped `Team`/`Collection` subjects.
- **Fix:** add one publisher bind + unbind expectation and a grant rejection for an unscoped Collection (and Team) subject.

### P3-2 — `isScopedId` is unused and weaker than the new contract
- `kernel/auth/scoped-id.ts:18-20` still returns `id.includes(":")`, so it reports `true` for a foreign-org prefix that `scopedId` now rejects. It has no caller anywhere in the repo; it is imported and re-exported only by `scope/helpers.ts:3,19`.
- **Fix:** delete `isScopedId` and its re-export (or make it org-aware and use it); do not leave a predicate that contradicts the enforced invariant.

### P3-3 — Seeding still has the direct-Keto write path that bypasses the server guard
- `seedMarketingScopeDemo` still PUTs the bindings through the API and ignores non-2xx/transport failures (`keto-tuples.ts:281-289`, `.catch(() => undefined)`) and then writes the same tuples directly to Keto (`:322-331`). The direct write is scoped and tested, but it bypasses the server/adaptor guard that would reject an unscoped shape, so a future id-shape drift would not be caught here.
- **Fix (non-blocking):** assert the API responses and rely on one path; drop the duplicate direct writes or document why the seed must bypass the API.

## Residual risk

- **Agent subjects are still not guarded at the Keto boundary.** The adapter validates `Team` and `Collection` subjects (`adapters/keto/authorization.ts:206-210`), but not `Agent` subjects; `scope/bindings.ts` strips the current org prefix from Agent subjects on read and its write callers use the already-org-scoped agent slug, so current paths are scoped. Hardening the adapter's subject check would close the same class of uneven guard; low immediate risk.
- **Existing data:** the new fail-closed `scopedId` and colon-rejecting slug boundary do not migrate pre-existing colon slugs or unscoped Keto tuples. That is the documented fresh reset + seed precondition; no data rewrite is in this diff. Legacy unscoped tuples are invisible to the new scoped reads rather than escalating access.
- **No authority widening in the delta:** `scopedId` throws rather than tolerating foreign ids, checks/grant now target the org's scoped ids, and the seed only writes fixture tuples. No casts or new dead code in product paths beyond P3-2.

## What was verified (repro)

Ran in `C:\Workspace\noname-lane-L62` at `HEAD = a123ea62ef5fd4b1e913ffc443bd73b9514702c7`:

`pnpm vitest run` on 8 touched/adjacent files — **8 files, 69 tests passed**:
- `packages/seeding/src/profiles/platform/keto-tuples.test.ts`
- `packages/server/src/domains/auth/adapters/keto/authorization.test.ts`
- `packages/server/src/domains/auth/authorization-service.test.ts`
- `packages/server/src/domains/auth/scope/tenant-isolation.test.ts`
- `packages/server/src/domains/agent/scope.test.ts`
- `packages/server/src/domains/agent/registry-service.test.ts`
- `packages/server/src/domains/agent/tool-definitions/agents/draft-tools.test.ts`
- `packages/server/src/domains/documents/http/api-permissions.test.ts`

No full `pnpm verify`, `pnpm -r typecheck`, Biome, build, seed, reset or snapshots were run (scoped-check instruction and wrap-up request; no stack touched). Those lane gates remain as recorded in `docs/progress/L95.md`; the round-1 P0/P1 defects are code-verified but **not yet live-re-walked** for Folder access bind/unbind and Teams membership.
