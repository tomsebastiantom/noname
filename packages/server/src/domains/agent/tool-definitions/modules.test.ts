import { describe, expect, it } from "vitest";
import { ContractError } from "../../../kernel/errors/domain-error";
import { expectedToolIdsFor, fixtureToolDeps, fixtureToolScope } from "./agents/fixtures";
import {
  AGENT_TOOL_MODULES,
  agentModule,
  buildRunToolDefinitions,
  moduleServes,
  registerAgentModule,
  toolIdsForAgentType,
} from "./registry";

/**
 * The registration regression test for lanes L38–L43 (F4 §5.1, the `90709b04` seam fix).
 *
 * Two things are being held here, and neither is decoration:
 *
 * 1. **The aggregator is how a per-agent module becomes a run's tool.** `registry.ts` cannot import a per-agent module:
 *    the module imports `agentModule` from it, so the reverse edge is an ESM cycle in which the module body executes
 *    before `AGENT_TOOL_IMPLEMENTATIONS` initialises — the TDZ `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS'
 *    before initialization` that L38 hit when it built the first typed agent. This file imports `./registry` **before any
 *    module that would evaluate it**, which is exactly the entry order that throws if that cycle returns; the test does
 *    not assert the throw because the import itself fails.
 * 2. **Registration is checked from the outside.** The ops module is asserted through `AGENT_TOOL_MODULES` after the
 *    aggregator ran, not from the module's own file — a module can be written and never registered, and that is the
 *    defect this test exists to make impossible to miss.
 */
describe("per-agent module registration", () => {
  it("registers the ops module through tools/modules", async () => {
    // The one dynamic import that proves the registration side effect: `tools/modules` is what the entry point
    // (`composition/agent-executors.ts`, `native/testing/mock-runner.ts`) imports. The import is the assertion — a file that exports a boolean to
    // say "I ran" would be a tautology (P2 T1: `REGISTERED_AGENT_MODULES` was exactly that, and is gone).
    await import("./modules");

    const ops = AGENT_TOOL_MODULES.filter((module) => module.forAgentTypes.includes("ops"));
    expect(ops).toHaveLength(1);
    expect([...(ops[0]?.ids ?? [])].sort()).toEqual(expectedToolIdsFor("ops"));
    expect(toolIdsForAgentType("ops")).toEqual(expect.arrayContaining(expectedToolIdsFor("ops")));
  });

  it("serves ops runs only — a typed run cannot borrow another agent's module", () => {
    const ops = AGENT_TOOL_MODULES.find((module) => module.forAgentTypes.includes("ops"));
    expect(ops).toBeDefined();
    expect(moduleServes(ops!, "ops")).toBe(true);
    expect(moduleServes(ops!, "analyst")).toBe(false);
    expect(moduleServes(ops!, "site_builder")).toBe(false);
    expect(moduleServes(ops!, null)).toBe(false);
  });

  it("builds the declared tools for an ops run", () => {
    // The union is generous by design (the ceiling narrows it); what matters is that every declared id is real.
    const tools = buildRunToolDefinitions(fixtureToolDeps(), fixtureToolScope(), "ops");
    expect(Object.keys(tools)).toEqual(expect.arrayContaining(expectedToolIdsFor("ops")));
  });

  it("refuses a second, equal declaration, so a lane cannot register two modules for one type", () => {
    const before = AGENT_TOOL_MODULES.length;
    // "Equal" is exact: the registry compares the declared ids **in order**, so the duplicate must repeat the module's own
    // declaration rather than a sorted copy of it (a reordered declaration is a different module, which is the point).
    const registered = AGENT_TOOL_MODULES.find((module) => module.forAgentTypes.includes("ops"));
    let refusal: unknown;
    try {
      registerAgentModule(agentModule(["ops"], [...(registered?.ids ?? [])]));
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ContractError);
    // The contract's own message is the subject; the reason is in the issue list.
    expect((refusal as ContractError).details).toMatchObject({
      issues: ["registers the same types and ids twice"],
    });
    // The refusal happens before the push: the registered set is unchanged.
    expect(AGENT_TOOL_MODULES).toHaveLength(before);
  });
});
