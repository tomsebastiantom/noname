/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * **The one-way edge is the point.** `registry.ts` never imports a per-agent module: this file imports them and calls
 * `registerAgentModule`, and the entry point imports this file for that side effect (`import "./tools/modules"`). A
 * per-agent module imports `agentModule` from `./registry`, so the registry is fully evaluated before any module body
 * runs — the reverse edge is the ESM cycle that threw `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS'
 * before initialization` at import, the defect L38 found while building the first typed agent (fixed on `main` in
 * `90709b04`). Import sorting may reorder the lines below; it cannot restore the cycle, because the cycle was the
 * registry importing a module, not the order of these imports.
 *
 * Adding a lane is one import + one `registerAgentModule(...)` call here.
 */
import { analystModule } from "./agents/analyst";
import { audienceModule } from "./agents/audience";
import { localizationModule } from "./agents/localization";
import { migrationModule } from "./agents/migration";
import { opsModule } from "./agents/ops";
import { siteBuilderModule } from "./agents/site-builder";
import { registerAgentModule } from "./registry";

// L38: analyst — reads only, no propose tool, no live write.
registerAgentModule(analystModule);
// L39: audience — reads the activity-type registry and the membership dataset, proposes one validated audience rule.
registerAgentModule(audienceModule);
// L40: site_builder — reads + layout/content proposals; no live write (D10).
registerAgentModule(siteBuilderModule);
// L41: localization — reads inventory with the target locale, proposes one translated update per entry.
registerAgentModule(localizationModule);
// L42: ops — the follow-up loop (template + aggregate_type + audience drafts, two reads, no live write).
registerAgentModule(opsModule);
// L43: migration — the only module that provides `readExternalSite`.
registerAgentModule(migrationModule);

export const REGISTERED_AGENT_MODULES = true;
