/**
 * AR-B1 handler wiring against a real Postgres: workflow start (root + nested child) and agent
 * task creation create the shared run rows and budget envelopes from the real catalogue/permissions
 * and existing policy; old rows fail closed; a cross-org parent is refused.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database. Run:
 *
 *   DATABASE_URL=postgres://... pnpm exec vitest run \
 *     packages/server/src/domains/run-tree/handler-wiring.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { PERMISSIONS } from "@noname/auth";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createCapabilityHandlerRunTree } from "../../composition/run-tree";
import { createDatabase, type Database } from "../../drizzle";
import { createAgentDomain } from "../agent";
import { createPostgresAgentTaskStorage } from "../agent/adapters/postgres";
import { createAgentRegistryStorage } from "../agent/adapters/registry-postgres";
import { agentTasks, registeredAgents } from "../agent/schema";
import { invokeCapabilityForRun } from "../capabilities/invoke";
import { capabilityEntries, createCapabilityRegistry } from "../capabilities/registry";
import { capabilityRunAuthority } from "../capabilities/run-authority";
import { workflowDocuments, workflowRunEvents, workflowRuns, workflows } from "../workflows/schema";
import { createWorkflowPostgresStore } from "../workflows/store";
import { createWorkflowTestService } from "../workflows/testing/author";
import {
  budgetEnvelopes,
  budgetLedger,
  budgetReservations,
  checkRunCapability,
  createHandlerRunTree,
  createRunRef,
  getBudgetEnvelope,
  getRunRef,
  runRefs,
} from "./index";

vi.mock("../agent/queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-handler-wiring-${randomUUID()}`;
const OTHER_ORG = `e2e-handler-wiring-other-${randomUUID()}`;
const ACTOR = { kind: "human" as const, id: "user-1" };
const PERMISSIONS_GRANTED = [PERMISSIONS.RUNTIME_READ, PERMISSIONS.CONTENT_DRAFT_WRITE];
const tenantSettingsStub = {
  get: async () => ({ agentPolicies: null }),
} as never;
/** The llm active-path-limits port: the run-tree budget callback takes the run-token limit from it. */
const llmStub = {
  selection: {
    resolveActivePathLimits: async () => {
      const tier = {
        monthlyTokens: null,
        runTokens: 1234,
        ratePerMinute: null,
        concurrency: null,
      };
      return { path: "platform", org: tier, scope: tier, user: tier };
    },
  },
} as never;

function ports() {
  return {
    notify: async () => ({ deliveryId: "delivery-1" }),
    audienceMemberships: async () => [] as string[],
  };
}

describe.skipIf(!databaseUrl)("AR-B1 handler run-tree wiring against a real database", () => {
  let db: Database;
  let registry: ReturnType<typeof createCapabilityRegistry>;
  let handlerRunTree: ReturnType<typeof createCapabilityHandlerRunTree>;
  let store: ReturnType<typeof createWorkflowPostgresStore>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string, 16);
    registry = createCapabilityRegistry(
      capabilityEntries({
        "a.read": {
          kind: "query",
          permission: PERMISSIONS.RUNTIME_READ,
          effect: "read",
          exposure: "internal",
          handler: async () => ({ ok: true }),
        },
        "b.write": {
          kind: "command",
          permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
          effect: "apply",
          exposure: "external",
          handler: async () => ({ ok: true }),
        },
      }),
    );
    handlerRunTree = createCapabilityHandlerRunTree({
      db,
      registry,
      llm: llmStub,
    });
    store = createWorkflowPostgresStore(db);
  });

  afterAll(async () => {
    for (const orgId of [ORG, OTHER_ORG]) {
      const runIds = (
        await db
          .select({ id: workflowRuns.id })
          .from(workflowRuns)
          .where(eq(workflowRuns.orgId, orgId))
      ).map((row) => row.id);
      if (runIds.length > 0) {
        await db.delete(workflowRunEvents).where(inArray(workflowRunEvents.runId, runIds));
      }
      await db.delete(workflowRuns).where(eq(workflowRuns.orgId, orgId));
      await db.delete(workflowDocuments).where(eq(workflowDocuments.orgId, orgId));
      await db.delete(workflows).where(eq(workflows.orgId, orgId));
      await db.delete(agentTasks).where(eq(agentTasks.orgId, orgId));
      await db.delete(registeredAgents).where(eq(registeredAgents.orgId, orgId));
      await db.delete(budgetLedger).where(eq(budgetLedger.orgId, orgId));
      await db.delete(budgetReservations).where(eq(budgetReservations.orgId, orgId));
      await db.delete(budgetEnvelopes).where(eq(budgetEnvelopes.orgId, orgId));
      await db.delete(runRefs).where(eq(runRefs.orgId, orgId));
    }
  });

  async function publish(service: ReturnType<typeof createWorkflowTestService>, document: unknown) {
    const created = await service.createWorkflow(ORG, ACTOR, document);
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const draft = created.value.versions.find((version) => version.status === "draft");
    if (!draft) throw new Error("created workflow has no working draft");
    const published = await service.publish(ORG, ACTOR, draft.id);
    if (!published.ok) throw new Error(published.error);
    return created.value.id;
  }

  function workflowService() {
    return createWorkflowTestService({ store, ports: ports(), runTree: handlerRunTree });
  }

  it("creates the workflow root run_ref and root envelope from catalogue, permissions and policy", async () => {
    const service = workflowService();
    const workflowId = await publish(service, {
      name: "root-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "t", kind: "transform", params: { expr: "'ok'" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const started = await service.startRun(ORG, ACTOR, { workflowId }, PERMISSIONS_GRANTED);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const runId = started.value.run.id;

    const ref = await getRunRef(db, ORG, runId);
    expect(ref).toMatchObject({
      id: runId,
      orgId: ORG,
      kind: "workflow",
      rootRunId: runId,
      parentRunId: null,
      depth: 0,
      actorUserId: "user-1",
      actorAgentKind: null,
      actorAgentId: null,
      channel: "internal",
      effectiveCaps: [
        "a.read",
        "b.write",
        "documents.content.inventory",
        "documents.content.propose",
        "documents.content.translate",
      ],
    });
    const envelope = await getBudgetEnvelope(db, { orgId: ORG, runId });
    expect(envelope?.tokenLimit).toBe(1234);
    expect(envelope?.parentEnvelopeId).toBeNull();
    const otherOrgRef = await getRunRef(db, OTHER_ORG, runId);
    expect(otherOrgRef).toBeNull();
  });

  it("creates the nested workflow child against the parent snapshot and envelope", async () => {
    const service = workflowService();
    await publish(service, {
      name: "child-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "t", kind: "transform", params: { expr: "'child'" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const parentWorkflowId = await publish(service, {
      name: "parent-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { name: "child-flow" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const started = await service.startRun(
      ORG,
      ACTOR,
      { workflowId: parentWorkflowId },
      PERMISSIONS_GRANTED,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const parent = started.value.run;
    const child = await store.findChildRun(ORG, parent.id, "call");
    expect(child).not.toBeNull();
    if (!child) return;
    const parentEnvelope = await getBudgetEnvelope(db, { orgId: ORG, runId: parent.id });
    const childEnvelope = await getBudgetEnvelope(db, { orgId: ORG, runId: child.id });
    const childRef = await getRunRef(db, ORG, child.id);
    expect(childRef).toMatchObject({
      id: child.id,
      orgId: ORG,
      kind: "workflow",
      rootRunId: parent.id,
      parentRunId: parent.id,
      depth: 1,
      actorUserId: "user-1",
      channel: "internal",
      effectiveCaps: [
        "a.read",
        "b.write",
        "documents.content.inventory",
        "documents.content.propose",
        "documents.content.translate",
      ],
    });
    expect(childEnvelope?.parentEnvelopeId).toBe(parentEnvelope?.id);
    expect(childEnvelope?.tokenLimit).toBeLessThanOrEqual(parentEnvelope?.tokenLimit ?? 0);
  });

  it("delegates first-slice internal capabilities through a workflow parent to its site_builder child", async () => {
    const parentId = randomUUID();
    await handlerRunTree.create({
      orgId: ORG,
      runId: parentId,
      kind: "workflow",
      parentRunId: null,
      actor: { channel: "internal", userId: "user-1" },
      permissions: PERMISSIONS_GRANTED,
      agentType: null,
      registeredAgentId: null,
    });
    const parentRef = await getRunRef(db, ORG, parentId);
    expect(parentRef?.effectiveCaps).toEqual(
      expect.arrayContaining(["documents.content.inventory", "documents.content.propose"]),
    );

    const childId = randomUUID();
    await handlerRunTree.create({
      orgId: ORG,
      runId: childId,
      kind: "agent",
      parentRunId: parentId,
      actor: { channel: "internal", agent: { kind: "internal", id: "site_builder" } },
      permissions: PERMISSIONS_GRANTED,
      agentType: "site_builder",
      registeredAgentId: null,
      allowedTools: [
        "readContentInventory",
        "generateLayoutDraft",
        "generateContentDraft",
        "readDocument",
      ],
    });
    const childRef = await getRunRef(db, ORG, childId);
    expect(childRef?.effectiveCaps).toEqual(
      expect.arrayContaining(["documents.content.inventory", "documents.content.propose"]),
    );
    expect(childRef?.effectiveCaps).not.toContain("documents.layout.propose");
  });

  it("resolves the catalogue type and per-agent envelope through the production agent domain", async () => {
    const taskStorage = createPostgresAgentTaskStorage(db);
    const registryStorage = createAgentRegistryStorage(db);
    const registered = await registryStorage.create({
      orgId: ORG,
      slug: "site-builder-agent",
      label: "Site builder",
      ownerUserId: "user-1",
      agentType: "site_builder",
    });
    const domain = createAgentDomain({
      registryStorage,
      taskStorage,
      executor: {} as never,
      authorization: {} as never,
      provisioner: {} as never,
      tenantSettings: tenantSettingsStub,
      evidence: { audit: async () => ({}) },
      runTree: handlerRunTree,
      workerErrorSink: null,
    });

    const task = await domain.taskService.create(
      ORG,
      {
        type: "generate_layout",
        prompt: "A layout",
        input: {
          actorGrant: {
            permissions: [PERMISSIONS.RUNTIME_READ],
          },
        },
        registeredAgentId: registered.id,
      },
      { actorType: "human", actorId: "user-1" },
    );

    const ref = await getRunRef(db, ORG, task.id);
    expect(ref).toMatchObject({
      id: task.id,
      orgId: ORG,
      kind: "agent",
      rootRunId: task.id,
      parentRunId: null,
      depth: 0,
      agentType: "site_builder",
      registeredAgentId: registered.id,
      actorUserId: "user-1",
      actorAgentKind: "internal",
      actorAgentId: "site_builder",
      channel: "internal",
      effectiveCaps: ["a.read"],
    });
    const envelope = await getBudgetEnvelope(db, { orgId: ORG, runId: task.id });
    // The run-tree token ceiling is the llm per-run limit (the old per-agent runCeiling is gone).
    expect(envelope?.tokenLimit).toBe(1234);
  });

  it("clamps a child envelope to the parent's stored token and cost limits", async () => {
    const parentId = randomUUID();
    await createRunRef(db, {
      orgId: ORG,
      id: parentId,
      kind: "workflow",
      actor: { channel: "internal" },
      authority: capabilityRunAuthority(registry, {
        permissions: PERMISSIONS_GRANTED,
        channel: "internal",
      }),
      budget: { tokenLimit: 500, costLimitMicros: 100 },
    });
    const clampTree = createHandlerRunTree({
      db,
      authority: ({ permissions, channel }) =>
        capabilityRunAuthority(registry, { permissions, channel }),
      budget: async () => ({ tokenLimit: 1234, costLimitMicros: 9999 }),
    });
    const child = await clampTree.create({
      orgId: ORG,
      runId: randomUUID(),
      kind: "workflow",
      parentRunId: parentId,
      actor: { channel: "internal" },
      permissions: PERMISSIONS_GRANTED,
    });
    const envelope = await getBudgetEnvelope(db, { orgId: ORG, runId: child.id });
    expect(envelope).toMatchObject({
      tokenLimit: 500,
      costLimitMicros: 100,
      parentEnvelopeId: (await getBudgetEnvelope(db, { orgId: ORG, runId: parentId }))?.id,
    });
  });

  it("refuses a child under an old parent (no run_ref) and a backfilled parent with no snapshot", async () => {
    const service = workflowService();
    const workflowId = await publish(service, {
      name: "old-parent-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "t", kind: "transform", params: { expr: "'ok'" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const definition = (await store.listDocumentVersions(ORG, workflowId))[0];
    if (!definition) throw new Error("no definition");
    const oldParent = await store.createRun({
      orgId: ORG,
      workflowId,
      definitionId: definition.id,
      name: "old-parent-flow",
      version: definition.version,
      driver: "durable",
      currentStep: "t",
      input: {},
      actorPermissions: PERMISSIONS_GRANTED,
    });

    const refusedNoRef = handlerRunTree.create({
      orgId: ORG,
      runId: randomUUID(),
      kind: "workflow",
      parentRunId: oldParent.id,
      actor: { channel: "internal" },
      permissions: PERMISSIONS_GRANTED,
    });
    await expect(refusedNoRef).rejects.toMatchObject({ code: "RUN_TREE_PARENT_NOT_FOUND" });

    const backfilledId = randomUUID();
    await db.insert(runRefs).values({
      id: backfilledId,
      orgId: ORG,
      kind: "workflow",
      rootRunId: backfilledId,
      parentRunId: null,
      depth: 0,
      actorUserId: null,
      actorAgentKind: null,
      actorAgentId: null,
      grantId: null,
      channel: "internal",
      effectiveCaps: null,
    });
    const refusedNoSnapshot = handlerRunTree.create({
      orgId: ORG,
      runId: randomUUID(),
      kind: "workflow",
      parentRunId: backfilledId,
      actor: { channel: "internal" },
      permissions: PERMISSIONS_GRANTED,
    });
    await expect(refusedNoSnapshot).rejects.toMatchObject({
      code: "RUN_TREE_PARENT_SNAPSHOT_MISSING",
    });

    const decision = await checkRunCapability(db, {
      orgId: ORG,
      runId: backfilledId,
      capability: "a.read",
    });
    expect(decision).toMatchObject({ allowed: false, reason: "authority_snapshot_missing" });

    const seam = await invokeCapabilityForRun(
      registry,
      {
        orgId: ORG,
        actor: { channel: "internal" },
        run: { runId: backfilledId, rootRunId: backfilledId, depth: 0 },
        name: "a.read",
        input: {},
        requestId: "req-old",
      },
      {
        runAuthority: (input) => checkRunCapability(db, input),
        currentPermissions: async () => [],
      },
    );
    expect(seam).toMatchObject({ ok: false, denial: { status: 403 } });
  });

  it("refuses a cross-org parent and cross-org run lookup", async () => {
    const service = workflowService();
    const workflowId = await publish(service, {
      name: "cross-org-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "t", kind: "transform", params: { expr: "'ok'" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const started = await service.startRun(ORG, ACTOR, { workflowId }, PERMISSIONS_GRANTED);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const parentId = started.value.run.id;

    await expect(
      handlerRunTree.create({
        orgId: OTHER_ORG,
        runId: randomUUID(),
        kind: "workflow",
        parentRunId: parentId,
        actor: { channel: "internal" },
        permissions: PERMISSIONS_GRANTED,
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_PARENT_NOT_FOUND" });

    const seam = await invokeCapabilityForRun(
      registry,
      {
        orgId: OTHER_ORG,
        actor: { channel: "internal" },
        run: { runId: parentId, rootRunId: parentId, depth: 0 },
        name: "a.read",
        input: {},
        requestId: "req-cross-org",
      },
      {
        runAuthority: (input) => checkRunCapability(db, input),
        currentPermissions: async () => [],
      },
    );
    expect(seam).toMatchObject({ ok: false, denial: { status: 404 } });
  });
});
