import type { StateMachineDefinition } from "@noname/contracts";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import {
  type CompilationPlanDeps,
  formatCompilationPlanResult,
  planCompilation,
  stateMachineVersionMapping,
} from "./compile-plan";
import type { CompilationSource } from "./compile-plan-build";
import { COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";
import type { WorkflowDocumentRow } from "./ports";

/**
 * RFC-WORKFLOW-006 §7 step 2 — the dry run **over stores**, without a database.
 *
 * Two things are proved here that the pure planner's tests cannot:
 *
 * 1. the **gates** the migration order requires (`refused === []`, `collisions === []`, parity green) are values computed
 *    from a real plan and a real parity run, and they fail when they should;
 * 2. the **aggregate-type-version → workflow-version mapping** is the plan itself — one entry per source construct, with the
 *    workflow version each identity resolves to. Re-running the plan against the documents it planned returns the same
 *    versions (`reuse`), which is what lets L30 resolve "cart v1" without a persisted mapping table.
 *
 * The database-gated sibling (`backfill-read.integration.test.ts`) runs the same plan over the real
 * `state_machine_versions` read.
 */

function sourceOf(rows: readonly CompilationSource[]): CompilationPlanDeps["sources"] {
  return {
    async listStateMachineVersions() {
      return { rows: [...rows], truncated: false };
    },
  };
}

function targetsOf(definitions: readonly WorkflowDocumentRow[]): CompilationPlanDeps["targets"] {
  return {
    async listDocuments() {
      return [...definitions];
    },
  };
}

function rowFromPlan(document: {
  orgId: string;
  documentName: string;
  version: number;
  document?: { name: string };
  source: WorkflowDocumentRow["source"];
}): WorkflowDocumentRow {
  return {
    id: `definition-${document.documentName}-v${document.version}`,
    orgId: document.orgId,
    name: document.documentName,
    version: document.version,
    status: "published",
    document: document.document as WorkflowDocumentRow["document"],
    createdBy: "backfill",
    createdAt: new Date("2026-12-08T12:00:00.000Z"),
    publishedAt: new Date("2026-12-08T12:00:00.000Z"),
    source: document.source,
  };
}

const cartV1: CompilationSource = {
  orgId: "org-1",
  name: "cart",
  version: 1,
  definition: cartStateMachine,
};

/**
 * A second, **different** version of the same stateMachine: v2 archives a paid order.
 *
 * The content differs on purpose. Two versions with identical content share a document fingerprint, and the planner then
 * legitimately reuses the newest published copy for both — which would make the mapping assertion below ambiguous rather
 * than wrong. A real v2 has a real change; the fixture has one too.
 */
const cartV2Definition: StateMachineDefinition = {
  name: "cart",
  initial: "active",
  version: 2,
  states: {
    ...cartStateMachine.states,
    paid: {
      on: {
        ...(cartStateMachine.states.paid?.on ?? {}),
        ARCHIVE_ORDER: { target: "archived" },
      },
    },
    archived: { final: true },
  },
};

const cartV2: CompilationSource = {
  orgId: "org-1",
  name: "cart",
  version: 2,
  definition: cartV2Definition,
};

describe("backfill dry run over stores", () => {
  it("plans every definition version, and its gates are green", async () => {
    const result = await planCompilation(
      {
        sources: sourceOf([cartV1, cartV2]),
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );

    expect(result.plan.dryRun).toBe(true);
    expect(result.plan.sources).toBe(2);
    // 13 events in the cart aggregate, one document each, and v2 is a new version of the same 13 documents.
    expect(result.plan.counts.create).toBe(14);
    expect(result.plan.counts["new-version"]).toBe(13);
    expect(result.gates).toEqual({
      refusedEmpty: true,
      collisionsEmpty: true,
      parityGreen: true,
      estateComplete: true,
      ok: true,
    });
    expect(result.parity).toHaveLength(2);
    for (const row of result.parity) {
      expect(row.translated).toBe(true);
      expect(row.ok).toBe(true);
      expect(row.assertions).toBeGreaterThan(0);
    }
    expect(result.truncatedOrgs).toEqual([]);
  });

  it("maps each state machine version to the workflow version it will leave in place", async () => {
    const result = await planCompilation(
      {
        sources: sourceOf([cartV1, cartV2]),
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );

    const mapping = stateMachineVersionMapping(result.plan);
    expect(mapping).toHaveLength(27);
    // Every identity is `<aggregate>/v<version>/<event>` and names its document and its workflow version.
    for (const entry of mapping) {
      expect(entry.identity).toBe(
        `${entry.stateMachine}/v${entry.stateMachineVersion}/${entry.event}`,
      );
      expect(entry.documentName.length).toBeGreaterThan(0);
    }
    // v1's documents are authored as v1; v2's shared documents are new versions of the same documents (v2), and the one
    // event v2 adds is a new document name of its own (v1).
    expect(
      mapping
        .filter((entry) => entry.stateMachineVersion === 1)
        .every((entry) => entry.action === "create" && entry.workflowVersion === 1),
    ).toBe(true);
    const v2 = mapping.filter((entry) => entry.stateMachineVersion === 2);
    expect(v2.filter((entry) => entry.action === "new-version")).toHaveLength(13);
    expect(
      v2
        .filter((entry) => entry.action === "new-version")
        .every((entry) => entry.workflowVersion === 2),
    ).toBe(true);
    expect(v2.filter((entry) => entry.action === "create")).toEqual([
      expect.objectContaining({ event: "ARCHIVE_ORDER", workflowVersion: 1 }),
    ]);
  });

  it("names its tenant on every mapping row, so two orgs cannot produce one ambiguous identity (P1-6)", async () => {
    const result = await planCompilation(
      {
        sources: {
          async listStateMachineVersions(orgId) {
            return { rows: [{ ...cartV1, orgId }], truncated: false };
          },
        },
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1", "org-2"],
    );

    const mapping = stateMachineVersionMapping(result.plan);
    const paid = mapping.filter((entry) => entry.event === "PAYMENT_SUCCEEDED");
    // Two tenants, two carts: the identity is identical, so the row must carry the org or the mapping is ambiguous — which
    // is exactly where L30 is told to resolve a definitionId from it.
    expect(paid.map((entry) => entry.identity)).toEqual([
      "cart/v1/PAYMENT_SUCCEEDED",
      "cart/v1/PAYMENT_SUCCEEDED",
    ]);
    expect(paid.map((entry) => entry.orgId)).toEqual(["org-1", "org-2"]);
    expect(new Set(mapping.map((entry) => `${entry.orgId}\u0000${entry.identity}`)).size).toBe(
      mapping.length,
    );
    // ...and the rendered dry run shows it, so an operator reading two orgs can tell the rows apart.
    expect(formatCompilationPlanResult(result)).toContain("[org-1] cart/v1/PAYMENT_SUCCEEDED");
    expect(formatCompilationPlanResult(result)).toContain("[org-2] cart/v1/PAYMENT_SUCCEEDED");
  });

  it("re-running against the documents it planned returns the same mapping — the plan is the mapping of record", async () => {
    const first = await planCompilation(
      {
        sources: sourceOf([cartV1, cartV2]),
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );
    const planned = first.plan.documents.map((document) => rowFromPlan(document));

    const second = await planCompilation(
      {
        sources: sourceOf([cartV1, cartV2]),
        targets: targetsOf(planned),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );

    expect(second.plan.counts["new-version"]).toBe(0);
    expect(second.plan.counts.create).toBe(0);
    expect(second.plan.counts.publish).toBe(0);
    expect(second.plan.counts.reuse).toBe(27);
    expect(second.gates.ok).toBe(true);
    // The decisive property for L30: identity → workflow version is unchanged by the re-run.
    const before = stateMachineVersionMapping(first.plan).map((entry) => [
      entry.identity,
      entry.workflowVersion,
    ]);
    const after = stateMachineVersionMapping(second.plan).map((entry) => [
      entry.identity,
      entry.workflowVersion,
    ]);
    expect(after).toEqual(before);
  });

  it("fails the refused gate — and names what was refused — instead of planning around it", async () => {
    const unexpressible: StateMachineDefinition = {
      name: "has-actions",
      initial: "a",
      states: {
        // The engine rejects entry actions (`runtime/aggregate-type-definition.ts`) and the translator refuses them by name; a backfill that
        // skipped this definition would leave the aggregate unmigrated with no record but this list.
        a: { entry: ["notify"], on: { GO: { target: "b" } } },
        b: { final: true },
      } as StateMachineDefinition["states"],
    };
    const result = await planCompilation(
      {
        sources: sourceOf([
          cartV1,
          { orgId: "org-1", name: "has-actions", version: 1, definition: unexpressible },
        ]),
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );

    expect(result.plan.refused).toHaveLength(1);
    expect(result.plan.refused[0]?.stateMachine).toBe("has-actions");
    expect(result.gates.refusedEmpty).toBe(false);
    expect(result.gates.ok).toBe(false);
    expect(result.parity.filter((row) => row.translated)).toHaveLength(1);
    expect(formatCompilationPlanResult(result)).toContain("gates: NOT OK");
  });

  it("renders the dry run a human reads: gates, plan, parity and the mapping", async () => {
    const result = await planCompilation(
      {
        sources: sourceOf([cartV1]),
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );

    const text = formatCompilationPlanResult(result);
    expect(text).toContain("Compilation dry run — gates: OK");
    expect(text).toContain(
      "State machine version → workflow document version (the mapping of record)",
    );
    expect(text).toContain("cart/v1/PAYMENT_SUCCEEDED");
    expect(text).toContain("Parity:");
  });

  it("marks a truncated version read instead of planning for part of the estate", async () => {
    const result = await planCompilation(
      {
        sources: {
          async listStateMachineVersions() {
            return { rows: [cartV1], truncated: true };
          },
        },
        targets: targetsOf([]),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      ["org-1"],
    );

    expect(result.truncatedOrgs).toEqual(["org-1"]);
    // **A gate, not a warning** (round 2, P1-2): a bounded read must not print GATES OK over a partial estate.
    expect(result.gates.estateComplete).toBe(false);
    expect(result.gates.ok).toBe(false);
    const text = formatCompilationPlanResult(result);
    expect(text).toContain("gates: NOT OK");
    expect(text).toContain("estate TRUNCATED");
    expect(text).toContain("ESTATE INCOMPLETE");
  });
});
