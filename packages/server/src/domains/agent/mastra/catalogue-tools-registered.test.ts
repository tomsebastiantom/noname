import { AGENT_CATALOGUE, AGENT_CATALOGUE_TOOL_IDS, AGENT_TOOL_GUARDS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
// The per-agent modules register through the aggregator; the reachability assertion is about the composed registry, so
// the test imports the composition root the entry points use (L43 — without it `readExternalSite` is unreachable).
import "./tools/modules";
import {
  AGENT_TOOL_MODULES,
  moduleServes,
  REGISTERED_AGENT_TOOL_IDS,
  toolIdsForAgentType,
} from "./tools/registry";

/**
 * The registration drift test (F4 §5.2/§13 item 2): the catalogue is a declaration, so something must check it against
 * what is actually registered.
 *
 * L36 landed the catalogue in its target state (one name, `readExternalSite`, had no implementation yet) and pinned the
 * difference in a two-direction ledger so the test could be green on a lane branch without hiding a typo. **L43
 * implements that tool and empties the ledger** — the F4 exit state. The constant stays as the pin: an entry is a named,
 * reviewed delivery gap, and the assertion is that the pending set equals the real gap *in both directions*, so a
 * missing tool is reported as missing and a stale entry fails. It is deliberately empty and must stay empty from here.
 */
const PENDING_CATALOGUE_TOOLS: Record<string, string> = {};

describe("catalogue tools are registered", () => {
  it("implements every catalogue tool, except the explicitly pending ones", () => {
    const catalogue = AGENT_CATALOGUE_TOOL_IDS;
    const missing = catalogue.filter(
      (tool) => !REGISTERED_AGENT_TOOL_IDS.includes(tool) && !(tool in PENDING_CATALOGUE_TOOLS),
    );
    expect(missing).toEqual([]);
  });

  it("keeps the pending list exactly equal to the gap it describes (empty since L43)", () => {
    // Both directions: a stale entry fails here, so a lane cannot leave the list behind and no later lane can add a
    // name to it to silence a failure.
    const actuallyMissing = AGENT_CATALOGUE_TOOL_IDS.filter(
      (tool) => !REGISTERED_AGENT_TOOL_IDS.includes(tool),
    );
    expect(actuallyMissing.sort()).toEqual(Object.keys(PENDING_CATALOGUE_TOOLS).sort());
    expect(Object.keys(PENDING_CATALOGUE_TOOLS)).toEqual([]);
  });

  it("gives every implemented and every catalogue tool a guard", () => {
    // A tool with no entry in the guard table is a tool the executor treats as `auto` by omission — the exact shape of
    // the bug where five `human_approval` tools ran like any other.
    const unguarded = [...REGISTERED_AGENT_TOOL_IDS, ...AGENT_CATALOGUE_TOOL_IDS].filter(
      (tool) => !(tool in AGENT_TOOL_GUARDS),
    );
    expect([...new Set(unguarded)]).toEqual([]);
  });

  it("guards every propose tool as human_approval and every read tool as auto", () => {
    for (const entry of AGENT_CATALOGUE) {
      for (const tool of entry.tools) {
        const guard = AGENT_TOOL_GUARDS[tool];
        const proposes = entry.draftKinds.length > 0 && tool.startsWith("generate");
        // A propose tool needs one approval row per run; a read tool never does.
        expect({ tool, guard }).toEqual({ tool, guard: proposes ? "human_approval" : "auto" });
      }
    }
  });

  it("reaches every catalogue line from a module, so the ceiling has something to narrow", () => {
    for (const entry of AGENT_CATALOGUE) {
      const available = toolIdsForAgentType(entry.type);
      for (const tool of entry.tools) {
        expect(available, `${entry.type} cannot reach ${tool}`).toContain(tool);
      }
    }
  });

  it("serves the shared modules to typed and untyped runs, and per-agent modules to their own type only", () => {
    const shared = AGENT_TOOL_MODULES.filter((module) => module.forAgentTypes.includes("*"));
    expect(shared.length).toBeGreaterThan(0);
    // A module that serves a named type must not serve another type: that is how a lane's file stays its catalogue line.
    for (const module of AGENT_TOOL_MODULES) {
      for (const type of module.forAgentTypes) {
        if (type === "*") continue;
        expect(moduleServes(module, type)).toBe(true);
        expect(moduleServes(module, `not-${type}`)).toBe(false);
      }
    }
  });
});
