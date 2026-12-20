import { agentModule } from "../registry";

/**
 * The localization agent's tool module (F4 §9, §12.4 L41) — this file **is** its catalogue line.
 *
 * The plan gives each of the six agents one file, and **the ids are declared literally** (P2 S5): a list derived from
 * `AGENT_CATALOGUE` through the fixture made the equality test compare the contract with itself, so a catalogue edit
 * that widened this agent would have moved both sides and stayed green. The declaration below is checked against
 * `AGENT_CATALOGUE.localization.tools` by `catalogue-tools-registered.test.ts` and by the equality test beside this
 * file, so neither side can drift silently.
 *
 * **Registration is not an import from `../registry`.** That would close the ESM cycle
 * `registry → localization → registry` and evaluate `agentModule()` before `AGENT_TOOL_IMPLEMENTATIONS` exists (the TDZ
 * `ReferenceError` L38 found building the first typed agent). The aggregator `../tools/modules` imports the registry
 * first and registers this module second.
 *
 * The agent's job (§9.1) is an **update of one existing entry in one locale, not a copy**: `generateTranslatedContentDraft`
 * reads the live entry, merges the model's proposal into the target locale with the write path's own builder, validates
 * the document that merge would produce, and only then proposes. The read pair (`readContentInventory` for one
 * registered content type with a `locale` argument that annotates `hasLocale` is the tenant's "what is untranslated"
 * query; `readDocument` reads one entry) is how the model chooses entries. The typed prompt's tenant vocabulary block,
 * when present, supplies
 * the registered type names and enabled locales (the target language maps to one of those enabled locales); when
 * it is absent or incomplete the brief tells the model to say so and ask instead of inventing.
 * Nothing in this file writes live state; apply belongs to the human content route and publishing stays the separate
 * publish gate.
 *
 * The translation tool carries the same per-document `agentCanViewDocument` gate `readDocument` applies (P2 X2): a
 * delegator scoped away from an entry cannot read it through the translation path either, and the prompt is enveloped
 * (P1 X1) so the entry's own text arrives as data.
 *
 * The run's instructions are the localization brief in `ai-generation/prompts/agent-system.ts` (§5.5, the plan's
 * per-agent prompt fragment): only localizable fields are translated, the live entry is updated rather than copied, and
 * legal pages are flagged for a human instead of being translated.
 */

/** The localization agent's catalogue tools, sorted: the `localization` entry's `tools`, verbatim. */
export const LOCALIZATION_TOOL_IDS = [
  "generateTranslatedContentDraft",
  "readContentInventory",
  "readDocument",
] as const;

export const localizationModule = agentModule(["localization"], LOCALIZATION_TOOL_IDS);
