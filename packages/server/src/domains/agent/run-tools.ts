import { ORCHESTRATE_TOOL_IDS } from "./mastra/guards";

/**
 * The tool allowlist a run actually gets: the registered agent's list **intersected with its catalogue entry**.
 *
 * F2 review P1-4: the catalogue's `tools` were declarative only, so an `analyst` (read-only, `draftKinds: []`) could
 * still be granted every orchestrate tool its registration listed — including `nango_trigger`. The catalogue entry
 * is the ceiling; the registration is the owner's narrower choice inside it.
 *
 * A legacy agent with no catalogue type keeps its registered list (the current behaviour) — the security boundary
 * is that `nango_trigger` is now `human_approval`, so no auto tool can act outside the tenant without a decision.
 */
export function resolveRunAllowedTools(input: {
  registeredTools: readonly string[];
  catalogueTools: readonly string[] | null;
  catalogueType: string | null;
}): string[] | null {
  const registered = input.registeredTools.filter((tool) => tool.trim().length > 0);
  if (!input.catalogueType) {
    // Unknown/legacy agent: the registered allowlist is the only constraint. `null` means "the executor default".
    return registered.length > 0 ? registered : null;
  }

  const ceiling = new Set(input.catalogueTools ?? []);
  const requested = registered.length > 0 ? registered : [...ceiling];
  const allowed = requested.filter((tool) => ceiling.has(tool));
  // A registered tool outside the catalogue is dropped, never widened: an empty list is a run with no tools.
  return allowed.filter((tool) => (ORCHESTRATE_TOOL_IDS as readonly string[]).includes(tool));
}
