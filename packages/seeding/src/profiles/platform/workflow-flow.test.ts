import { describe, expect, it, vi } from "vitest";
import { WORKFLOW_STARTER_TEMPLATES } from "../../../../contracts/src/workflow-templates";
import { validateWorkflowDocument } from "../../../../server/src/domains/workflows/document";
import {
  createMemoryWorkflowStore,
  createMemoryWorkflowStore as createTemplateStore,
} from "../../../../server/src/domains/workflows/memory-store";
import {
  createWorkflowService as createTemplateService,
  createWorkflowService,
} from "../../../../server/src/domains/workflows/service";
import type { WorkflowSeedApi } from "./workflow-flow";
import { seedWelcomeSeries, WELCOME_SERIES_DOCUMENT, WELCOME_SERIES_NAME } from "./workflow-flow";

/**
 * The seeded flow is the *demonstrable* part of A1 (RFC-COMMS-005 §2). It is validated with the server's own publish gate,
 * not a copy of it, so a grammar change cannot leave a definition the seeder would store and the runner refuse.
 */
describe("the seeded welcome-series flow", () => {
  it("is publishable by the real grammar (durable driver)", () => {
    const result = validateWorkflowDocument(WELCOME_SERIES_DOCUMENT);

    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("is the RFC's shape: send → wait → switch on an audience, with both branches ending the run", () => {
    const kinds = WELCOME_SERIES_DOCUMENT.steps.map((step) => step.kind);
    expect(kinds.slice(0, 2)).toEqual(["send", "wait"]);
    expect(kinds).toContain("switch");
    expect(kinds).toContain("resolve");

    const resolve = WELCOME_SERIES_DOCUMENT.steps.find((step) => step.kind === "resolve");
    expect(resolve?.params).toMatchObject({ from: "audience", key: "repeat-buyers" });

    const branches = WELCOME_SERIES_DOCUMENT.steps.filter(
      (step) => step.kind === "send" && step.id !== "hello",
    );
    expect(branches).toHaveLength(2);
    // A linear send continues to the following step, so each branch must say where it goes — otherwise the
    // `returning` branch would send the newcomer message too.
    for (const branch of branches) expect(branch.next).toBe("done");

    const route = WELCOME_SERIES_DOCUMENT.steps.find((step) => step.kind === "switch");
    if (route?.kind !== "switch") throw new Error("no switch");
    expect(route.params).toHaveLength(2);
    // The fallback is the last case and carries no `when` (the grammar refuses any other arrangement).
    expect(route.params[1]).not.toHaveProperty("when");
  });
});

/**
 * A real, in-memory workflow service behind the seeder's narrow API. Using the service (not a hand-written double)
 * proves the seed's workflow-id calls against the same rules an operator's HTTP calls run through.
 */
function serviceApi() {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: {} });
  const ORG = "org-1";
  const ACTOR = { kind: "human" as const, id: "seed" };
  const fail = (result: { ok: false; error: string }): never => {
    throw new Error(result.error);
  };
  const api: WorkflowSeedApi = {
    listWorkflows: async () => service.listWorkflows(ORG),
    createWorkflow: async (document, seedKey) => {
      const created = await service.createWorkflow(
        ORG,
        ACTOR,
        document,
        seedKey ? { seedKey } : undefined,
      );
      return created.ok ? created.value : fail(created);
    },
    saveDraft: async (workflowId, document) => {
      const saved = await service.saveDraft(ORG, ACTOR, workflowId, document);
      return saved.ok ? saved.value : fail(saved);
    },
    publishWorkflow: async (workflowId) => {
      const published = await service.publishWorkflow(ORG, ACTOR, workflowId);
      return published.ok ? published.value : fail(published);
    },
    log: () => undefined,
  };
  return { api, service, ORG };
}

function versionsOf(workflow: { versions: { status: string }[] }) {
  return workflow.versions.map((version) => version.status);
}

describe("seeding the flow is idempotent", () => {
  it("creates and publishes when the tenant has no such workflow", async () => {
    const { api, service } = serviceApi();

    const outcome = await seedWelcomeSeries(api);

    expect(outcome.action).toBe("created");
    expect(outcome.version).toBe(1);
    const [workflow] = await service.listWorkflows("org-1");
    expect(workflow?.id).toBe(outcome.workflowId);
    expect(workflow?.name).toBe(WELCOME_SERIES_NAME);
    expect(versionsOf(workflow)).toEqual(["published"]);
  });

  it("leaves an identical published version alone (a re-seed must not mint a version)", async () => {
    const { api, service } = serviceApi();
    const first = await seedWelcomeSeries(api);

    const again = await seedWelcomeSeries(api);

    expect(again).toEqual({ action: "unchanged", workflowId: first.workflowId, version: 1 });
    const workflows = await service.listWorkflows("org-1");
    expect(workflows).toHaveLength(1);
    expect(versionsOf(workflows[0])).toEqual(["published"]);
  });

  it("publishes an identical working draft instead of creating a duplicate workflow", async () => {
    const { api, service } = serviceApi();
    const created = await service.createWorkflow(
      "org-1",
      { kind: "human", id: "seed" },
      WELCOME_SERIES_DOCUMENT,
      { seedKey: WELCOME_SERIES_NAME },
    );
    if (!created.ok) throw new Error(created.error);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toEqual({ action: "published", workflowId: created.value.id, version: 1 });
    const workflows = await service.listWorkflows("org-1");
    expect(workflows).toHaveLength(1);
    expect(versionsOf(workflows[0])).toEqual(["published"]);
  });

  it("treats a stored document with a different key order as the same flow", async () => {
    // `jsonb` does not preserve the author's key order — Postgres returns keys by length, then bytes — so a string
    // comparison "authored literal vs stored row" is never equal and every seed minted a new version. This is the shape
    // the database actually hands back: same document, different key order.
    const reordered = <T>(value: T): T => {
      if (Array.isArray(value)) return value.map(reordered) as T;
      if (typeof value !== "object" || value === null) return value;
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .reverse()
          .map((key) => [key, reordered(record[key])]),
      ) as T;
    };
    const { api, service } = serviceApi();
    const created = await service.createWorkflow(
      "org-1",
      { kind: "human", id: "seed" },
      reordered(WELCOME_SERIES_DOCUMENT),
      { seedKey: WELCOME_SERIES_NAME },
    );
    if (!created.ok) throw new Error(created.error);
    const published = await service.publishWorkflow(
      "org-1",
      { kind: "human", id: "seed" },
      created.value.id,
    );
    if (!published.ok) throw new Error(published.error);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toMatchObject({
      action: "unchanged",
      version: 1,
      workflowId: created.value.id,
    });
    expect(versionsOf((await service.listWorkflows("org-1"))[0])).toEqual(["published"]);
  });

  it("publishes a new numbered version of the same workflow when the live content differs", async () => {
    const { api, service } = serviceApi();
    const created = await service.createWorkflow(
      "org-1",
      { kind: "human", id: "seed" },
      { ...WELCOME_SERIES_DOCUMENT, description: "an older flow" },
      { seedKey: WELCOME_SERIES_NAME },
    );
    if (!created.ok) throw new Error(created.error);
    const published = await service.publishWorkflow(
      "org-1",
      { kind: "human", id: "seed" },
      created.value.id,
    );
    if (!published.ok) throw new Error(published.error);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toEqual({ action: "published", workflowId: created.value.id, version: 2 });
    const workflows = await service.listWorkflows("org-1");
    expect(workflows).toHaveLength(1);
    expect(versionsOf(workflows[0]).sort()).toEqual(["published", "published"]);
  });

  it("leaves an identical live version alone even when the operator has an unpublished edit (S1)", async () => {
    const { api, service } = serviceApi();
    const first = await seedWelcomeSeries(api);
    // The operator saves a different working draft after the seed; the seed sees its own content is already live and
    // must not overwrite or publish the operator's draft. There is still only one draft (the S1 invariant).
    const saved = await service.saveDraft(
      "org-1",
      { kind: "human", id: "operator" },
      first.workflowId,
      {
        ...WELCOME_SERIES_DOCUMENT,
        description: "operator edit",
      },
    );
    if (!saved.ok) throw new Error(saved.error);
    expect(versionsOf(saved.value).sort()).toEqual(["draft", "published"]);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toEqual({ action: "unchanged", workflowId: first.workflowId, version: 1 });
    const workflows = await service.listWorkflows("org-1");
    expect(workflows).toHaveLength(1);
    const drafts = workflows[0].versions.filter((version) => version.status === "draft");
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.document.description).toBe("operator edit");
  });

  it("never adopts an operator workflow that happens to carry the same display name (identity is the seedKey)", async () => {
    const { api, service } = serviceApi();
    const operator = await service.createWorkflow(
      "org-1",
      { kind: "human", id: "operator" },
      { ...WELCOME_SERIES_DOCUMENT, description: "the operator's own workflow" },
    );
    if (!operator.ok) throw new Error(operator.error);

    const seeded = await seedWelcomeSeries(api);

    expect(seeded.action).toBe("created");
    expect(seeded.workflowId).not.toBe(operator.value.id);
    const workflows = await service.listWorkflows("org-1");
    expect(workflows).toHaveLength(2);
    const untouched = workflows.find((workflow) => workflow.id === operator.value.id);
    expect(untouched?.name).toBe(WELCOME_SERIES_NAME);
    expect(untouched?.versions.map((version) => version.status)).toEqual(["draft"]);
    expect(untouched?.versions[0]?.document.description).toBe("the operator's own workflow");
    // The seeded item is found again by its own marker, not by its name.
    expect(workflows.find((workflow) => workflow.id === seeded.workflowId)?.seedKey).toBe(
      WELCOME_SERIES_NAME,
    );
    expect((await seedWelcomeSeries(api)).action).toBe("unchanged");
  });
});

/**
 * The C1 gallery starter templates are ordinary hand-written documents — each must pass the same publish gate an
 * operator's document passes, or the gallery would offer a dead end.
 */
describe("the starter workflow templates", () => {
  it("ships three distinct templates that all pass the real publish grammar", () => {
    expect(WORKFLOW_STARTER_TEMPLATES).toHaveLength(3);
    expect(new Set(WORKFLOW_STARTER_TEMPLATES.map((template) => template.id)).size).toBe(3);
    expect(new Set(WORKFLOW_STARTER_TEMPLATES.map((template) => template.name)).size).toBe(3);
    for (const template of WORKFLOW_STARTER_TEMPLATES) {
      const result = validateWorkflowDocument(template.document, { driver: "durable" });
      expect(result.issues, template.id).toEqual([]);
      expect(result.valid, template.id).toBe(true);
    }
  });

  it("creates each template as a new unpublished workflow with its own id (ordinary draft, no shared row)", async () => {
    const store = createTemplateStore();
    const service = createTemplateService({ store, ports: {} });
    const actor = { kind: "human" as const, id: "operator" };
    const ids: string[] = [];
    for (const template of WORKFLOW_STARTER_TEMPLATES) {
      const created = await service.createWorkflow("org-1", actor, template.document);
      if (!created.ok) throw new Error(JSON.stringify(created.issues));
      ids.push(created.value.id);
      expect(created.value.source).toBeNull();
      expect(created.value.versions.map((version) => version.status)).toEqual(["draft"]);
    }
    expect(new Set(ids).size).toBe(3);
    expect(await service.listWorkflows("org-1")).toHaveLength(3);
  });
});
/**
 * "Seeded and runnable" is one claim, so it is tested as one: the *seeded literal* is published and run through the real
 * service. This is not a live walk (a lane never starts a server); it is the execution proof the walk then confirms.
 */
describe("the seeded flow runs: send → wait → switch on a live audience", () => {
  const T0 = new Date("2026-12-05T12:00:00.000Z");

  async function runWith(memberships: string[]) {
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => ({ deliveryId: "delivery-1" }));
    let now = T0;
    const service = createWorkflowService({
      store,
      ports: { notify, audienceMemberships: vi.fn(async () => memberships) },
      now: () => now,
    });
    const created = await service.createWorkflow(
      "org-1",
      { kind: "human", id: "admin" },
      WELCOME_SERIES_DOCUMENT,
    );
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const published = await service.publishWorkflow(
      "org-1",
      { kind: "human", id: "admin" },
      created.value.id,
    );
    if (!published.ok) throw new Error(published.error);

    const started = await service.startRun(
      "org-1",
      { kind: "human", id: "admin" },
      {
        workflowId: created.value.id,
        input: { to: "buyer@example.com", userId: "user-1" },
      },
      // The demo admin's real grant: the kernel definition permission plus the commerce vertical key the manifest projects.
      ["runtime:define", "commerce:orders_view"],
    );
    if (!started.ok) throw new Error(started.error);
    // The first send ran and the wait parks the run. A wait completes by elapsing, so the parked row already names the
    // step after it (RFC-002 §10, deviation 2) and `next_step_at` is the deadline.
    expect(started.value.run.status).toBe("waiting");
    expect(started.value.run.currentStep).toBe("member");
    expect(started.value.run.nextStepAt?.getTime()).toBe(T0.getTime() + 2 * 86_400_000);
    expect(notify).toHaveBeenCalledTimes(1);

    now = new Date(T0.getTime() + 3 * 86_400_000);
    const resumed = await service.resumeRun("org-1", started.value.run.id);
    if (!resumed.ok) throw new Error(resumed.error);
    return { run: resumed.value.run, events: resumed.value.events, notify };
  }

  it("takes the audience branch when the person is a member, and records the fact it decided on", async () => {
    const { run, events, notify } = await runWith(["repeat-buyers"]);

    expect(run.status).toBe("done");
    expect(run.facts.repeatBuyer).toEqual({ audienceKey: "repeat-buyers", member: true });
    const route = events.find(
      (event) => event.stepId === "route" && event.type === "step_completed",
    );
    expect(route?.payload.branch).toEqual({ "repeatBuyer.member": true });
    // hello + the `returning` branch only: the two branch sends are exclusive.
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("takes the default branch when the person is not a member", async () => {
    const { run, events, notify } = await runWith([]);

    expect(run.status).toBe("done");
    expect(run.facts.repeatBuyer).toEqual({ audienceKey: "repeat-buyers", member: false });
    const route = events.find(
      (event) => event.stepId === "route" && event.type === "step_completed",
    );
    expect(route?.payload.branch).toBe("default");
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
