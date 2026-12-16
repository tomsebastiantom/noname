import type { StateMachineDefinition } from "@noname/contracts";
import {
  cartStateMachine,
  inventoryStateMachine,
} from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import {
  applyCompilation,
  type CompilationApplyResult,
  convergenceVerdict,
  formatCompilationApply,
  gateRefusal,
} from "./compile-apply";
import { type CompilationPlanDeps, planCompilation } from "./compile-plan";
import type { CompilationPlan } from "./compile-plan-build";
import { COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDocumentRow, WorkflowRunStore } from "./ports";
import { createWorkflowTestService } from "./testing/author";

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
  rows: readonly { name: string; version: number; definition: StateMachineDefinition }[],
) {
  return {
    async listStateMachineVersions() {
      return { rows: rows.map((row) => ({ orgId: ORG, ...row })), truncated: false };
    },
  };
}

const commerceSources = sourcesOf([
  { name: cartStateMachine.name, version: 1, definition: cartStateMachine },
  {
    name: inventoryStateMachine.name,
    version: 1,
    definition: inventoryStateMachine,
  },
]);

async function planOf(
  store: WorkflowRunStore,
  options: { sources?: CompilationPlanDeps["sources"]; truncated?: boolean } = {},
) {
  const sources =
    options.sources ??
    (options.truncated
      ? { listStateMachineVersions: async () => ({ rows: [], truncated: true }) }
      : commerceSources);
  return planCompilation({ sources, targets: store, guards: COMMERCE_GUARD_TRANSLATIONS }, [ORG]);
}

/** A store + the **real definition service** (`createWorkflowService`) — the apply path has no writer of its own. */
function workspace() {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowTestService({ store, ports: {} });
  return { store, service };
}

async function apply(
  store: WorkflowRunStore,
  service: ReturnType<typeof createWorkflowService>,
  actor: Parameters<typeof applyCompilation>[0]["actor"] = OPERATOR,
): Promise<CompilationApplyResult> {
  const result = await planOf(store);
  return applyCompilation({ result, service, actor });
}

function publishedRows(store: ReturnType<typeof createMemoryWorkflowStore>) {
  return store.listDocuments(ORG);
}

describe("the apply path refuses before it writes", () => {
  it("refuses on a refused definition, and leaves the store empty", async () => {
    const { store, service } = workspace();
    const unexpressible: StateMachineDefinition = {
      name: "has-actions",
      initial: "a",
      states: {
        a: { entry: ["notify"], on: { GO: { target: "b" } } },
        b: { final: true },
      } as StateMachineDefinition["states"],
    };
    const result = await planOf(store, {
      sources: sourcesOf([{ name: "has-actions", version: 1, definition: unexpressible }]),
    });
    expect(result.gates.refusedEmpty).toBe(false);

    const applied = await applyCompilation({ result, service, actor: OPERATOR });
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
    const applied = await applyCompilation({ result, service, actor: OPERATOR });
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

    const applied = await applyCompilation({ result: plan, service, actor: OPERATOR });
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
      expect(document.documentId).not.toBeNull();
      expect(ids.has(document.documentId as string)).toBe(true);
    }
  });

  it("publishes a stored-but-unpublished version instead of authoring a duplicate (the crash window)", async () => {
    const { store, service } = workspace();
    // A crash between author and publish leaves exactly this: a draft whose content is already right.
    const plan = await planOf(store);
    const target = plan.plan.documents.find((document) => document.document);
    if (!target?.document) throw new Error("the plan must carry a document to author");
    // The crash window is a draft the *compile* authored and had not yet published, so it carries the
    // compiler's source (DECISION-WORKFLOW-AUTHORING-UX D2); a hand-authored draft of the same content is not
    // adopted into the compiled family.
    const drafted = await service.createGeneratedWorkflow(ORG, OPERATOR, target.document, {
      stateMachine: target.stateMachine,
      stateMachineVersion: target.stateMachineVersion,
      event: target.event,
    });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;

    // The plan now says `publish` for that document — not `new-version`, which would mint v2 for content stored at v1.
    const rePlanned = await planOf(store);
    const entry = rePlanned.plan.documents.find(
      (document) => document.documentName === target.documentName,
    );
    expect(entry?.action).toBe("publish");
    expect(entry?.version).toBe(1);

    const applied = await applyCompilation({ result: rePlanned, service, actor: OPERATOR });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    const versions = (await publishedRows(store))
      .filter((row) => row.name === target.documentName)
      .map((row) => row.version);
    // One version, and it is published: no duplicate was minted for the same content.
    expect(versions).toEqual([1]);
  });

  it("refuses to adopt a hand-authored draft of the same content into the compiled family", async () => {
    const { store, service } = workspace();
    const plan = await planOf(store);
    const target = plan.plan.documents.find((document) => document.document);
    if (!target?.document) throw new Error("the plan must carry a document to author");

    // The same content, authored by hand: the planner will not treat it as a compiled document (the provenance differs),
    // so it plans a new compiled version; the guarded write then refuses the family's mixed origin.
    const authored = await service.createWorkflow(ORG, OPERATOR, target.document);
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;

    const rePlanned = await planOf(store);
    const entry = rePlanned.plan.documents.find(
      (document) => document.documentName === target.documentName,
    );
    expect(entry?.action).toBe("create");
    // Identity Option A: the hand-authored workflow keeps its own id; a generated workflow of the same label is a
    // separate item, never an adoption of the manual draft.
    expect(entry?.workflowId).toBeNull();

    const applied = await applyCompilation({ result: rePlanned, service, actor: OPERATOR });
    expect(applied.ok).toBe(true);
    const generated = (await service.listWorkflows(ORG)).find(
      (workflow) => workflow.id !== authored.value.id && workflow.name === target.documentName,
    );
    const generatedRows = (await publishedRows(store)).filter(
      (row) =>
        row.workflowId === generated?.id && row.status === "published" && row.source !== null,
    );
    expect(generatedRows).toHaveLength(1);
    const manual = await store.getWorkflowView(ORG, authored.value.id);
    expect(manual?.versions[0]?.source).toBeNull();
    expect(manual?.versions[0]?.status).toBe("draft");
  });

  it("keeps one generated workflow per event across two machine versions in ONE plan (identity Option A)", async () => {
    const { store, service } = workspace();
    const v1 = cartStateMachine;
    const v2 = { ...cartStateMachine, version: 2 };
    const plan = await planOf(store, {
      sources: sourcesOf([
        { name: v1.name, version: 1, definition: v1 },
        { name: v2.name, version: 2, definition: v2 },
      ]),
    });
    expect(plan.plan.counts.create).toBe(13);
    expect(plan.plan.counts["new-version"]).toBe(13);

    const applied = await applyCompilation({ result: plan, service, actor: OPERATOR });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.counts.authored).toBe(26);
    expect(applied.counts.published).toBe(26);

    // One workflow per event (13, not 26), each carrying both machine versions as versions of the same workflow id.
    const workflows = await service.listWorkflows(ORG);
    expect(workflows).toHaveLength(13);
    expect(new Set(workflows.map((workflow) => workflow.id)).size).toBe(13);
    for (const workflow of workflows) {
      expect(workflow.versions.map((version) => version.version).sort()).toEqual([1, 2]);
      expect(workflow.versions.every((version) => version.status === "published")).toBe(true);
      expect(
        new Set(workflow.versions.map((version) => version.source?.stateMachineVersion)),
      ).toEqual(new Set([1, 2]));
    }
    // Both rows applied for one event name the same workflow id.
    const addToCart = applied.applied.filter(
      (document) => document.documentName === "cart-addtocart",
    );
    expect(addToCart).toHaveLength(2);
    expect(new Set(addToCart.map((document) => document.workflowId)).size).toBe(1);

    // A re-run after the two-version apply converges: every event is reused.
    const after = await planOf(store, {
      sources: sourcesOf([
        { name: v1.name, version: 1, definition: v1 },
        { name: v2.name, version: 2, definition: v2 },
      ]),
    });
    expect(after.plan.counts.reuse).toBe(26);
  });

  it("prints what changed, and what it left alone", async () => {
    const { store, service } = workspace();
    const plan = await planOf(store);
    const first = await applyCompilation({ result: plan, service, actor: OPERATOR });
    const text = formatCompilationApply(first, plan.plan);
    expect(text).toContain("Compilation apply — PUBLISHED");
    expect(text).toContain("authored and published");
    expect(text).toContain("v1:");

    const second = await applyCompilation({
      result: await planOf(store),
      service,
      actor: OPERATOR,
    });
    const secondText = formatCompilationApply(second, plan.plan);
    expect(secondText).toContain("unchanged (already published)");
    expect(secondText).toContain("authored 0");
  });
});

describe("the apply path converges", () => {
  it("a second run writes nothing, and the re-plan says `reuse` at the same version for every document", async () => {
    const { store, service } = workspace();
    const before = await planOf(store);
    const first = await applyCompilation({ result: before, service, actor: OPERATOR });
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
    const mappingOf = (plan: CompilationPlan) =>
      plan.documents.map((document) => ({
        identity: document.identity,
        documentName: document.documentName,
        version: document.version,
      }));
    expect(mappingOf(after.plan)).toEqual(mappingOf(before.plan));

    const rowCount = (await publishedRows(store)).length;
    const second = await applyCompilation({ result: after, service, actor: OPERATOR });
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
      stateMachine: "cart",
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
    const plan = (action: "reuse" | "new-version", version: number): CompilationPlan => ({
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
    const first = await applyCompilation({ result: plan, service, actor: OPERATOR });
    expect(first.ok).toBe(true);
    const second = await planOf(store);
    const rows: readonly WorkflowDocumentRow[] = second.definitions;
    expect(rows).toHaveLength(second.plan.documents.length);
    expect(rows.every((row) => row.status === "published")).toBe(true);
  });
});
