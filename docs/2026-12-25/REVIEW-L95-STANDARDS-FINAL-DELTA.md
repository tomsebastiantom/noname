# L95 — Standards final delta review

**Reviewer:** review-l93-standards (signed) · **Date:** 2026-12-25
**Lane:** L95 · **Branch:** `lane/L95-scope-bindings` · **Previous pin:** `a123ea62` · **Final pin:** `e65c184d`
**Documents read:** [`REVIEW-L95-STANDARDS.md`](./REVIEW-L95-STANDARDS.md) (round 2), the `a123ea62..e65c184d` diff, and the current files it touches. No source or test modified; this file is the only file written.

## Verdict

**PASS** — the round-2 P3 clean-ups are landed in the delta; no P0/P1/P2 and no new source findings.

## Delta checked (by reading the diff and current files)

- **Unused `isScopedId` removed:** `packages/server/src/kernel/auth/scoped-id.ts:1-16` now exports only `scopedId`; `packages/server/src/domains/auth/scope/helpers.ts:3,19` no longer imports or re-exports it. The previous round's dead/contradictory predicate is gone; no remaining references were present before the removal.
- **Publisher bind/unbind + grant coverage:** `packages/server/src/domains/auth/authorization-service.test.ts:261-291` now asserts both scoped `Collection:<org>:<collection>` + `Team:<org>:<team>` tuples for `bindCollectionTeamPublishers` and `unbindCollectionTeamPublishers`. `packages/seeding/src/profiles/platform/keto-tuples.test.ts` now also invokes `grantTeamPublisher` and expects the scoped `Team:<org>:<team>#publishers` payload.
- **Adapter negative subject guard:** `packages/server/src/domains/auth/scope/tenant-isolation.test.ts:103-132` asserts an unscoped `Team` subject and an unscoped `Collection` subject both reject with `/org-scoped/` before any fetch; this closes the round-2 P3-1 test gap.
- **Store wording corrected:** `docs/2026-12-25/ACCESS-SCOPE-BINDINGS-FIX.md:37` and `docs/progress/L95.md` now describe the seed's bare Store object as a legacy unscoped seed-only shape that bypasses the adapter guard, rather than claiming "no current reader". The certainty about Keto expanding the seeded Document Store subject set is documented as a follow-up, not a code change.
- No product logic, authority, route, schema, or cast changed in this delta; the review-round-2 note in `docs/progress/L95.md` accurately records the outcomes.

## Non-blocking observations

- `bindCollectionTeamPublishers` in `keto-tuples.ts` is still not directly asserted by the seeding test (only `bindCollectionTeamEditors`, `grantTeamEditor`, `grantTeamPublisher` and `linkDocumentToStoreEditors` are); the server-side publisher test plus the symmetric editors test cover the production path. Optional to add when the seed test is next touched.
- The seed's duplicate API-PUT-then-direct-Keto writes and the silent API `.catch` remain (named follow-up in `docs/progress/L95.md`), as does the intentionally bare Store fixture. Neither is introduced or widened by this delta; the API path is the live-walk subject.
- Full gates, typecheck/Biome, fresh reset+seed and the live Keto allow/deny re-walk are the coordinator's running acceptance evidence; as instructed, no tests or gates were run for this micro-delta. Verification was by reading the delta and current source/tests; no test-result claims are made here.
