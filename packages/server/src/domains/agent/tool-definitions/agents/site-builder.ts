import { agentModule } from "../registry";

/**
 * The **site_builder** agent (F4 §6, lane L40).
 *
 * The concrete job is one page in one requested locale: a `layout` draft (`operation: "create"`, a `templateName`)
 * plus one `content` draft (`operation: "create"`, a `contentType`, a `locale`), reviewed and applied through the
 * draft path, published through the normal publish gate. A per-enabled-locale set of drafts is a translation request
 * the user has to make explicitly; without it the content draft uses the requested locale or the tenant default.
 *
 * Four tools, and this declaration is the whole wiring:
 *
 * - `readContentInventory` — entries of **one** registered content type, labelled with the locales each entry
 *   carries. It takes its `type` as input and never enumerates content types; the typed prompt's tenant vocabulary
 *   block, when present, lists the registered types and enabled locales (and the brief tells the agent to ask when
 *   it is absent/incomplete), so the agent reads this tool before proposing instead of inventing a type or a locale
 *   (`generateContentDraft`'s validator uses the same tenant locales, §5.6).
 * - `readDocument` — one entry or layout by id, when the prompt names an existing page. Its result arrives inside the
 *   untrusted-data envelope (§5.5), and no input schema here carries an `orgId` (D9).
 * - `generateLayoutDraft` — proposes the page. L36 hardened it to validate with `validateSpec`/`validateTemplateName`
 *   **before** proposing (D4), so an invalid layout spec proposes nothing and returns `invalid_output`; a reviewer is
 *   never handed a spec that cannot create a layout (§6.7).
 * - `generateContentDraft` — proposes an entry for one `contentType`, optionally for one `locale` (§5.6). Validated
 *   against the content type's own schema when the type is registered.
 *
 * **No live write.** D10 removed `patchLayoutDraft` from this catalogue entry: that tool writes a published layout the
 * moment it runs, and a typed agent holding it is a second path around the draft invariant (its approval guard is per
 * run, not per write). The catalogue already reflects D10 (`contracts/src/agent.ts:187`) and this module matches it
 * exactly, because the ids below are declared literally (P2 S5) — the same shape `migration.ts` uses. The untyped
 * editor path keeps both live writes unchanged (`DEFAULT_TOOL_IDS`). `site-builder.test.ts` asserts the absence three
 * ways, and asserts that a registration naming a live-write tool is dropped by the catalogue ceiling.
 *
 * **Where this file is registered:** `tools/modules.ts` imports it and calls
 * `registerAgentModule(siteBuilderModule)` — the entry points (`composition/agent-executors.ts`, `native/testing/mock-runner.ts`) import that
 * aggregator for the side effect. This file must never be imported by `registry.ts`: that closes the cycle
 * `registry → site-builder → registry`, and a top-level `agentModule(...)` would then read
 * `AGENT_TOOL_IMPLEMENTATIONS` in its temporal dead zone and throw `ReferenceError: Cannot access
 * 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` — the defect L38 found on the first typed agent, fixed on `main`
 * in `90709b04`. `site-builder.test.ts` imports the aggregator and asserts the registration, so the cycle cannot come
 * back silently.
 *
 * The four ids are written out below: the contract is the single declaration of what a site-builder run may touch, and
 * deriving this list from `AGENT_CATALOGUE` would have made `site-builder.test.ts`'s equality check compare the contract
 * with itself. Declared literally, a catalogue edit that widens this agent fails in this lane and makes a person decide
 * whether the new tool belongs to a proposing, non-writing page author.
 */

/** The site_builder agent's catalogue tools, sorted: the `site_builder` entry's `tools`, verbatim. */
export const SITE_BUILDER_TOOL_IDS = [
  "generateContentDraft",
  "generateLayoutDraft",
  "readContentInventory",
  "readDocument",
] as const;

export const siteBuilderModule = agentModule(["site_builder"], SITE_BUILDER_TOOL_IDS);
