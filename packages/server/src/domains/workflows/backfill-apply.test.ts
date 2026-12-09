import type { AggregateTypeDefinition } from "@noname/contracts";
import {
  cartAggregateType,
  inventoryAggregateType,
} from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import {
  applyBackfillPlan,
  type BackfillApplyResult,
  convergenceVerdict,
  formatBackfillApplyResult,
  gateRefusal,
} from "./backfill-apply";
import { type BackfillReadDeps, planBackfillOverStores } from "./backfill-plan";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDefinitionRow, WorkflowRunStore } from "./ports";
import { createWorkflowService } from "./service";
import type { BackfillPlan } from "./translate-backfill";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * RFC-WORKFLOW-006 §7 step 3 — **the apply path**: publish the planned documents, converge, and refuse on any gate failure.
 *
 * The properties this file locks, in the order the operator depends on them:
 *
 * 1. **Nothing is written when a gate fails** (refused, collisions, parity, estate) — an apply over a partial estate is the
 *    half-migration the gates exist to prevent;
 * 2. **publishing is a human act** — a non-human actor is refused before the plan is even looked at;
 * 3. **it goes through RFC-005's lifecycle** — every row ends `published` with the operator recorded as its author, and the
 *    rows are the store's own, not a writer beside it;
 * 4. **it converges** — a re-run publishes nothing and the re-plan says `reuse` for every document at the same version,
 *    including the crash window between author and publish;
 * 5. **it prints what changed**, because an operator approves a diff, not a count.
 */

const ORG = "org-apply";
const OPERATOR = { kind: "human" as const, id: "operator-l30" };

function sourcesOf(
  rows: readonly { name: string; version: number; definition: AggregateTypeDefinition }[],
) {
  return {
    async listDefinitionVersions() {
      return { rows: rows.map((row) => ({ orgId: ORG, ...row })), truncated: false };
    },
  };
}

const commerceSources = sourcesOf([
  { name: cartAggregateType.name, version: 1, definition: cartAggregateType },
  {
    name: inventoryAggregateType.name,
    version: 1,
    definition: inventoryAggregateType,
  },
]);

async function planOf(
  store: WorkflowRunStore,
  options: { sources?: BackfillReadDeps["sources"]; truncated?: boolean } = {},
) {
  const sources =
    options.sources ??
    (options.truncated
      ? { listDefinitionVersions: async () => ({ rows: [], truncated: true }) }
      : commerceSources);
  return planBackfillOverStores({ sources, targets: store, guards: COMMERCE_GUARD_TRANSLATIONS }, [
    ORG,
  ]);
}

/** A store + the **real definition service** (`createWorkflowService`) — the apply path has no writer of its own. */
function workspace() {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: {} });
  return { store, service };
}

async function apply(
  store: WorkflowRunStore,
  service: ReturnType<typeof createWorkflowService>,
  actor: Parameters<typeof applyBackfillPlan>[0]["actor"] = OPERATOR,
): Promise<BackfillApplyResult> {
  const result = await planOf(store);
  return applyBackfillPlan({ result, service, actor });
}

function publishedRows(store: ReturnType<typeof createMemoryWorkflowStore>) {
  return store.listDefinitions(ORG);
}

describe("the apply path refuses before it writes", () => {
  it("refuses on a refused definition, and leaves the store empty", async () => {
    const { store, service } = workspace();
    const unexpressible: AggregateTypeDefinition = {
      name: "has-actions",
      initial: "a",
      states: {
        a: { entry: ["notify"], on: { GO: { target: "b" } } },
        b: { final: true },
      } as AggregateTypeDefinition["states"],
    };
    const result = await planOf(store, {
      sources: sourcesOf([{ name: "has-actions", version: 1, definition: unexpressible }]),
    });
    expect(result.gates.refusedEmpty).toBe(false);

    const applied = await applyBackfillPlan({ result, service, actor: OPERATOR });
    expect(applied.ok).toBe(false);
    if (applied.ok) return;
    expect(applied.reason).toContain("refusing to publish");
    expect(applied.reason).toContain("refused");
    expect(applied.applied).toEqual([]);
    expect(await publishedRows(store)).toHaveLength(0);
  });

  it("refuses when the estate read was truncated — a partial plan cannot gate a migration", async () => {
    const { store, service } = workspace();
    const result = await planOf(store, { truncated: true });
    expect(result.gates.estateComplete).toBe(false);
    const applied = await applyBackfillPlan({ result, service, actor: OPERATOR });
    expect(applied.ok).toBe(false);
    if (applied.ok) return;
    expect(applied.reason).toContain("TRUNCATED");
    expect(await publishedRows(store)).toHaveLength(0);
  });

  it("names each failing gate it refuses on (all four, as values)", async () => {
    const { store, service } = workspace();
    const result = await planOf(store);
    const refused = gateRefusal({
      ...result,
      gates: {
        refusedEmpty: false,
        collisionsEmpty: false,
        parityGreen: false,
        estateComplete: false,
        ok: false,
      },
      truncatedOrgs: [ORG],
    });
    expect(refused).toContain("refused 0");
    expect(refused).toContain("collisions 0");
    expect(refused).toContain("parity RED");
    expect(refused).toContain(`estate TRUNCATED (${ORG})`);
    expect(gateRefusal(result)).toBeNull();
    // And the service was never needed for the refusal: it is decided from the plan alone.
    expect(service).toBeDefined();
  });

  it("refuses a non-human actor before looking at the plan (publishing stays human-only)", async () => {
    for (const actor of [
      { kind: "agent" as const, id: "an-agent" },
      { kind: "engine" as const, id: "engine" },
      { kind: "workflow-token" as const, id: "tok" },
    ]) {
      const { store, service } = workspace();
      const applied = await apply(store, service, actor);
      expect(applied.ok, actor.kind).toBe(false);
      if (applied.ok) continue;
      expect(applied.reason).toContain("human");
      expect(applied.reason).toContain(actor.kind);
      expect(await publishedRows(store)).toHaveLength(0);
    }
  });
});

describe("the apply path publishes through the lifecycle", () => {
  it("authors and publishes every planned document, under the named operator", async () => {
    const { store, service } = workspace();
    const plan = await planOf(store);
    const documents = plan.plan.documents.length;
    expect(documents).toBeGreaterThan(0);

    const applied = await applyBackfillPlan({ result: plan, service, actor: OPERATOR });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.counts.authored).toBe(documents);
    expect(applied.counts.published).toBe(documents);
    expect(applied.counts.unchanged).toBe(0);
    expect(applied.applied).toHaveLength(documents);

    const rows = await publishedRows(store);
    expect(rows).toHaveLength(documents);
    for (const row of rows) {
      expect(row.status).toBe("published");
      // The lifecycle recorded the person who published, not "a script".
      expect(row.createdBy).toBe(OPERATOR.id);
      expect(row.publishedAt).not.toBeNull();
    }
    // The applied ids are the rows' ids: the apply answers with what it wrote, so L31 can pin from it.
    const ids = new Set(rows.map((row) => row.id));
    for (const document of applied.applied) {
      expect(document.definitionId).not.toBeNull();
      expect(ids.has(document.definitionId as string)).toBe(true);
    }
  });

  it("publishes a stored-but-unpublished version instead of authoring a duplicate (the crash window)", async () => {
    const { store, service } = workspace();
    // A crash between author and publish leaves exactly this: a draft whose content is already right.
    const plan = await planOf(store);
    const target = plan.plan.documents.find((document) => document.document);
    if (!target?.document) throw new Error("the plan must carry a document to author");
    const drafted = await service.createDraft(ORG, OPERATOR, target.document);
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;

    // The plan now says `publish` for that document — not `new-version`, which would mint v2 for content stored at v1.
    const rePlanned = await planOf(store);
    const entry = rePlanned.plan.documents.find(
      (document) => document.documentName === target.documentName,
    );
    expect(entry?.action).toBe("publish");
    expect(entry?.version).toBe(1);

    const applied = await applyBackfillPlan({ result: rePlanned, service, actor: OPERATOR });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    const versions = (await publishedRows(store))
      .filter((row) => row.name === target.documentName)
      .map((row) => row.version);
    // One version, and it is published: no duplicate was minted for the same content.
    expect(versions).toEqual([1]);
  });

  it("prints what changed, and what it left alone", async () => {
    const { store, service } = workspace();
    const plan = await planOf(store);
    const first = await applyBackfillPlan({ result: plan, service, actor: OPERATOR });
    const text = formatBackfillApplyResult(first, plan.plan);
    expect(text).toContain("Backfill apply — PUBLISHED");
    expect(text).toContain("authored and published");
    expect(text).toContain("v1:");

    const second = await applyBackfillPlan({
      result: await planOf(store),
      service,
      actor: OPERATOR,
    });
    const secondText = formatBackfillApplyResult(second, plan.plan);
    expect(secondText).toContain("unchanged (already published)");
    expect(secondText).toContain("authored 0");
  });
});

describe("the apply path converges", () => {
  it("a second run writes nothing, and the re-plan says `reuse` at the same version for every document", async () => {
    const { store, service } = workspace();
    const before = await planOf(store);
    const first = await applyBackfillPlan({ result: before, service, actor: OPERATOR });
    expect(first.ok).toBe(true);

    const after = await planOf(store);
    expect(after.gates.ok).toBe(true);
    const verdict = convergenceVerdict(before.plan, after.plan);
    expect(verdict.problems).toEqual([]);
    expect(verdict.converged).toBe(true);
    expect(after.plan.counts.reuse).toBe(before.plan.documents.length);
    expect(after.plan.counts.create).toBe(0);
    expect(after.plan.counts["new-version"]).toBe(0);
    expect(after.plan.counts.publish).toBe(0);

    // The identity → document name/version mapping is unchanged by the publish (RFC §7 step 3's gate).
    const mappingOf = (plan: BackfillPlan) =>
      plan.documents.map((document) => ({
        identity: document.identity,
        documentName: document.documentName,
        version: document.version,
      }));
    expect(mappingOf(after.plan)).toEqual(mappingOf(before.plan));

    const rowCount = (await publishedRows(store)).length;
    const second = await applyBackfillPlan({ result: after, service, actor: OPERATOR });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.counts.authored).toBe(0);
    expect(second.counts.published).toBe(0);
    expect(second.counts.unchanged).toBe(before.plan.documents.length);
    expect((await publishedRows(store)).length).toBe(rowCount);
  });

  it("reports a document that re-plans as something other than `reuse` instead of calling it converged", () => {
    const document = (action: "reuse" | "new-version", version: number) => ({
      orgId: ORG,
      aggregate: "cart",
      typeVersion: 1,
      event: "addToCart",
      workflowEvent: "addtocart",
      documentName: "cart-addtocart",
      version,
      identity: "cart/v1/addToCart",
      fingerprint: "f".repeat(64),
      action,
      reason: "test",
    });
    const plan = (action: "reuse" | "new-version", version: number): BackfillPlan => ({
      dryRun: true,
      planVersion: 2,
      sources: 1,
      documents: [document(action, version)],
      refused: [],
      collisions: [],
      counts: {
        create: 0,
        "new-version": action === "new-version" ? 1 : 0,
        publish: 0,
        reuse: action === "reuse" ? 1 : 0,
        refused: 0,
        collision: 0,
      },
      declaredDifferences: [],
    });

    const converged = convergenceVerdict(plan("reuse", 1), plan("reuse", 1));
    expect(converged).toEqual({ converged: true, problems: [] });

    const drifted = convergenceVerdict(plan("reuse", 1), plan("new-version", 2));
    expect(drifted.converged).toBe(false);
    expect(drifted.problems.join("\n")).toContain("re-planned as `new-version`");
    expect(drifted.problems.join("\n")).toContain("resolved to cart-addtocart v2");
  });
});

/** The rows the plan read are the ones the apply resolves ids from — asserted, because a re-read would drift. */
describe("the apply reads the same definitions the plan judged", () => {
  it("carries the plan's own definition rows", async () => {
    const { store, service } = workspace();
    const plan = await planOf(store);
    expect(plan.definitions).toEqual([]);
    const first = await applyBackfillPlan({ result: plan, service, actor: OPERATOR });
    expect(first.ok).toBe(true);
    const second = await planOf(store);
    const rows: readonly WorkflowDefinitionRow[] = second.definitions;
    expect(rows).toHaveLength(second.plan.documents.length);
    expect(rows.every((row) => row.status === "published")).toBe(true);
  });
});
