# W-AR-B2 — first-slice agent capabilities + derived Mastra tools

**Date:** 2026-12-19
**Row:** AR-B2 (workstream B, first-slice tool conversion)
**Merged revision:** `d65e80ff` (`l66-merged`; lane `lane/L66` tip `ea6db045`, code `9499fce3`; base `7572ed76`)
**Status:** **BUILT (walk owed — shared Postgres/integration)** — dual review PASS after fixes; coordinator gates pending in this file.

## Delivered

- Five domain-owned, framework-free capability definitions under `domains/agent/capabilities/definitions/`:
  `readDocument → documents.read`, `readContentInventory → documents.content.inventory`,
  `generateLayoutDraft → documents.layout.propose`, `generateContentDraft → documents.content.propose`,
  `generateTranslatedContentDraft → documents.content.translate`. Metadata: internal exposure, read/query or
  propose/command+human approval; schemas + handlers + per-run `authorize`.
- `agentCapabilityDeclaration` + run-local `firstSliceCatalogueForRun`; per-run capability runtime bound to the
  run's draft sink, artifacts, tokens, AgentRunContext; metadata-only registry for authority snapshots.
- Mastra definitions are derived by `createCapabilityDerivedTool` from the capability definitions; execution goes
  through `invokeCapabilityForRun` with actor/run read from `run_refs` (authority, idempotency, audit, extension).
  Old hand-written wrappers removed; framework-free helpers moved to `domains/agent/` with re-export shims.
- `authorize` hooks run before idempotency replay for translation/read/inventory; handler checks remain defense-in-depth.
- Registered agent `allowedTools` is folded into the root authority snapshot (`runToolsOf` → `HandlerRunInput.allowedTools`).
- Internal-only capabilities are not registered in the global HTTP/MCP registry; exposure tests assert absent from
  MCP `tools/list`/`tools/call` and HTTP capability route. B3 still owns transport enforcement for exposure.

## Review

- Standards: first FAIL (raw `throw new Error` in metadata-only stub tripped error-taxonomy ratchet; P2 authority
  allowlist; P3 authorize replay/fail-closed tests), fixed `9499fce3` → delta PASS.
- Spec/DDD: first FAIL (per-document authorization skipped on translation idempotency replay; capability definitions
  still inside Mastra modules; allowlist not in snapshot), fixed `9499fce3` → delta PASS.
- Known non-blocking: authorize-hook I/O errors fail closed as permission denials; tiny race can cache handler-level
  denial if grant changes between authorize and handler; adapter maps by reason string; some BOMs introduced;
  composition runtime getRunRef unit not direct; double reads in authorize+handler. Shared Postgres walk owed.

## Coordinator evidence

| Check | Result |
|---|---|
| Lane scoped / reviewer tests | 509 passed, 47 skipped broad; focused review 86; server+verticals typecheck 0; biome on changed files 0 |
| After E2 merge, `pnpm agent:eval` | FAILED (7 passed/5 failed/1 error): fixture runtime lacked B2 `deps.capabilities`, tools refused `capability_runtime_unavailable` — fixed by L68 fixture reconciliation (see W-AR-E2/L68) |
| `pnpm -r typecheck` on merged main | exit 0 |
| Full `pnpm test` on merged final | pending; see below |
| Embedded PG / shared Postgres walk | pending below |

Coordinator on merged final `424c7c54`: embedded Postgres 17 walk (`node .dsh/scratch/pgtest/run-b1.mjs`)
— migrate exit 0, run-tree + handler-wiring suite **43/43 passed**; full `pnpm test` **995 files
passed | 24 skipped (1019); 6742 tests passed | 107 skipped (6849); exit 0**; `pnpm -r typecheck`
exit 0; `pnpm agent:eval` **13 passed / 0 failed / 0 error**. Wave-3 follow-ups: L68 fixture
reconciliation with this capability seam (merged `2a1991fa`), L70 UTF-8/BOM restoration (merged
`424c7c54`) after full-suite encoding guards flagged the moved capability files.

## Not proved / environment limit

- Shared Postgres `192.168.2.16:30432` unreachable; no shared migration/walk. Coordinator embedded-PG run still owed.
- No C loop/model gateway rewrite; Mastra remains behind `AgentExecutor`. No B3 external grants/filtered `tools/list`/
  transport exposure enforcement. Approval `human` remains metadata; existing executor `agent_approvals` gate enforces.
- Old/backfilled runs fail closed; pre-B1 untyped runs get all five internal names; probe/registration fallback documented.
