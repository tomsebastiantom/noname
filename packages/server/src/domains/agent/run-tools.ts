import { ORCHESTRATE_TOOL_IDS } from "./tool-definitions/active-tools";

/**
 * The tool allowlist a run actually gets: the registered agent's list **intersected with its catalogue entry**.
 *
 * F2 review P1-4: the catalogue's `tools` were declarative only, so an `analyst` (read-only, `draftKinds: []`) could
 * still be granted every orchestrate tool its registration listed — including `nango_trigger`. The catalogue entry
 * is the ceiling; the registration is the owner's narrower choice inside it.
 *
 * **An empty registration is an empty allowlist, typed or not (P2 X4).** A legacy agent (no catalogue type) used to
 * read `[]` as "no constraint" and fall back to the executor's default set — the widest list in the system. That made
 * `allowedTools: []` mean two opposite things depending on whether the agent happened to have a catalogue entry, and
 * the legacy reading was the dangerous one: a registration that names no tool received every tool. `[]` now means
 * "no tools" on both paths. The type is `string[]`, never `null`, so no caller can re-introduce a default by accident.
 */
export function resolveRunAllowedTools(input: {
  registeredTools: readonly string[];
  catalogueTools: readonly string[] | null;
  catalogueType: string | null;
}): string[] {
  const registered = input.registeredTools.filter((tool) => tool.trim().length > 0);
  if (!input.catalogueType) {
    // Unknown/legacy agent: the registered allowlist is the only constraint, and an empty one allows
    // nothing. Unknown/stale ids are dropped here so the native executor never throws on an old
    // registration; the executor's own hard failure remains for a hand-built invalid allowlist.
    return registered.filter((tool) => (ORCHESTRATE_TOOL_IDS as readonly string[]).includes(tool));
  }

  const ceiling = new Set(input.catalogueTools ?? []);
  const requested = registered.length > 0 ? registered : [...ceiling];
  const allowed = requested.filter((tool) => ceiling.has(tool));
  // A registered tool outside the catalogue is dropped, never widened: an empty list is a run with no tools.
  return allowed.filter((tool) => (ORCHESTRATE_TOOL_IDS as readonly string[]).includes(tool));
}
