import { type AgentToolModule, agentModule } from "../registry";
import { READ_EXTERNAL_SITE_TOOL_ID } from "./read-external-site";

/**
 * The migration agent's tool module (F4 §8, plan §12.4 — L43).
 *
 * **This file is its catalogue line.** The ids below are the migration entry's `tools` in
 * `contracts/src/agent.ts`, verbatim; `migration.test.ts` asserts they equal `expectedToolIdsFor("migration")`, so a
 * catalogue edit and this file cannot drift apart silently. The ids are *declared here*, not derived from the
 * catalogue: deriving them would make that equality assertion tautological and lose the drift protection the fixture
 * exists for.
 *
 * **Registration.** `tools/modules.ts` imports this file and calls `registerAgentModule(migrationModule)`. That
 * aggregator imports the registry *first* — the per-agent module imports `agentModule` from `./registry`, so a registry
 * that imported the modules back would close an ESM cycle and evaluate this body before
 * `AGENT_TOOL_IMPLEMENTATIONS` exists (`ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before
 * initialization`, reproduced in `docs/progress/L43.md`). With the aggregator in between, the top-level
 * `agentModule(...)` below is safe and the file stays the one-line catalogue assertion the plan promises.
 */

/** The catalogue type this module serves — and only this one: a typed run cannot borrow another agent's module. */
export const MIGRATION_AGENT_TYPES = ["migration"] as const;

/**
 * The migration agent's tools (F4 §8.2), sorted:
 *
 * - `readExternalSite` — one page of the tenant's connected source as a bounded, enveloped outline (this lane);
 * - `readContentInventory` — what already exists, so an import is not duplicated (L36);
 * - `generateLayoutDraft`, `generateContentDraft` — one draft per imported page/entry (existing, validated);
 * - `generateRedirectMapDraft` — the old→new map as a `content` draft of documents type `redirect` (L36's tool; L44
 *   registers the type and the edge behaviour — this lane proposes the map, it does not implement the storage).
 *
 * Deliberately absent: `nango_trigger` (§5.3 removed it — an arbitrary provider action is not a read) and both live
 * writes (`patchLayoutDraft`, `updateDraftField`), which `catalogue-live-write-tools.test.ts` pins for every entry.
 */
export const MIGRATION_TOOL_IDS = [
  "generateContentDraft",
  "generateLayoutDraft",
  "generateRedirectMapDraft",
  "readContentInventory",
  READ_EXTERNAL_SITE_TOOL_ID,
] as const;

/** The module. Top-level construction is safe only through `tools/modules.ts` (see above). */
export const migrationModule: AgentToolModule = agentModule(
  MIGRATION_AGENT_TYPES,
  MIGRATION_TOOL_IDS,
);
