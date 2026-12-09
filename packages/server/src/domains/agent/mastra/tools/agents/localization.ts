import { agentModule } from "../registry";
import { expectedToolIdsFor } from "./fixtures";

/**
 * The localization agent's tool module (F4 §9, §12.4 L41) — this file **is** its catalogue line.
 *
 * The plan gives each of the six agents one file, and the ids come from the contract fixture rather than a local copy, so
 * `AGENT_CATALOGUE.localization.tools` and the tools a localization run can reach cannot disagree: this declaration is
 * checked from both sides by `catalogue-tools-registered.test.ts` and the equality test beside this file.
 *
 * **Registration is not an import from `../registry`.** That would close the ESM cycle
 * `registry → localization → registry` and evaluate `agentModule()` before `AGENT_TOOL_IMPLEMENTATIONS` exists (the TDZ
 * `ReferenceError` L38 found building the first typed agent). The aggregator `../tools/modules` imports the registry
 * first and registers this module second.
 *
 * The agent's job (§9.1) is an **update of one existing entry in one locale, not a copy**: `generateTranslatedContentDraft`
 * reads the live entry, merges the model's proposal into the target locale with the write path's own builder, validates
 * the document that merge would produce, and only then proposes. The read pair (`readContentInventory` with a `locale`
 * filter is the tenant's "what is untranslated" query, `readDocument` reads one entry) is how the model chooses entries.
 * Nothing in this file writes live state; apply belongs to the human content route and publishing stays the separate
 * publish gate.
 *
 * The run's instructions are the localization brief in `ai-generation/prompts/agent-system.ts` (§5.5, the plan's
 * per-agent prompt fragment): only localizable fields are translated, the live entry is updated rather than copied, and
 * legal pages are flagged for a human instead of being translated.
 */
export const localizationModule = agentModule(["localization"], expectedToolIdsFor("localization"));
