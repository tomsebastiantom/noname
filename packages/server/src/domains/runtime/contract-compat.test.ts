import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contractIsNarrower,
  contractSearchMatches,
  instanceSatisfiesContract,
  type StateMachineInstanceDTO,
  searchMatchesContract,
} from "./contract-compat";

/**
 * VER-06: the commerce vertical cannot import the server, so its state machine contract and the adapter type are two
 * declarations. This guard is the reason they cannot drift: if either shape changes alone, the assertions below stop
 * type-checking (`pnpm -r typecheck` is the test).
 */
describe("state machine contract compatibility", () => {
  it("round-trips an adapter instance through the consumer contract", () => {
    const adapter: StateMachineInstanceDTO = {
      id: "i1",
      orgId: "org-1",
      stateMachine: "cart",
      currentState: "active",
      context: {},
      revision: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    expect(instanceSatisfiesContract(adapter)).toMatchObject({ id: "i1", stateMachine: "cart" });
    expect(contractIsNarrower(instanceSatisfiesContract(adapter))).toMatchObject({
      orgId: "org-1",
    });
  });

  it("queries are interchangeable in both directions", () => {
    const query = { stateMachine: "cart", limit: 10 };

    expect(searchMatchesContract(query)).toEqual(query);
    expect(contractSearchMatches(query)).toEqual(query);
  });

  it("the source has no third copy of the instance shape", () => {
    const source = readFileSync(
      new URL("../../../../verticals/src/commerce/capabilities.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/type StateMachineInstance = \{/);
    expect(source).not.toMatch(/type StateMachineSearchQuery = \{/);
    expect(source).toMatch(/from "\.\/aggregate-contract"/);
  });
});
