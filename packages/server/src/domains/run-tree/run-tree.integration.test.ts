/**
 * Run tree, authority snapshot and budget envelopes against a real Postgres.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database. The SQL that matters here is
 * transactional: the ancestor-chain reservation and the row lock that serialises it cannot be
 * proved by an in-memory store.
 *
 *   DATABASE_URL=postgres://... pnpm exec vitest run \
 *     packages/server/src/domains/run-tree/run-tree.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { agentTasks, registeredAgents } from "../agent/schema";
import { workflowDocuments, workflowRuns, workflows } from "../workflows/schema";
import { DEFAULT_MAX_RUN_DEPTH } from "./authority";
import {
  type BudgetEnvelopeRow,
  budgetEnvelopes,
  budgetLedger,
  budgetReservations,
  type RunRefRow,
  runRefs,
} from "./schema";
import {
  checkRunCapability,
  consumeBudget,
  consumeBudgetTx,
  createChildBudgetEnvelope,
  createChildBudgetEnvelopeTx,
  createRootBudgetEnvelope,
  createRootBudgetEnvelopeTx,
  createRunRef,
  createRunRefTx,
  getBudgetEnvelope,
  getRunRef,
  releaseBudget,
  releaseBudgetTx,
  reserveBudget,
  reserveBudgetTx,
} from "./service";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-run-tree-${randomUUID()}`;
const OTHER_ORG = `e2e-run-tree-other-${randomUUID()}`;

const PERMISSION_OF: Record<string, string> = {
  "a.read": "perm.a",
  "b.write": "perm.b",
  "c.apply": "perm.c",
  "d.extra": "perm.d",
  "e.delete": "perm.e",
};

function authorityFor(capabilities: readonly string[]) {
  return {
    grantCapabilities: capabilities,
    catalogueCapabilities: capabilities,
    userPermissions: [
      ...new Set(capabilities.map((capability) => PERMISSION_OF[capability])),
    ].filter((permission): permission is string => permission !== undefined),
    channelCapabilities: capabilities,
    permissionOf: (capability: string) => PERMISSION_OF[capability],
  };
}

describe.skipIf(!databaseUrl)("run tree and budget envelopes against a real database", () => {
  let db: Database;
  let rootCounter = 0;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string, 16);
  });

  afterAll(async () => {
    for (const orgId of [ORG, OTHER_ORG]) {
      await db.delete(budgetLedger).where(eq(budgetLedger.orgId, orgId));
      await db.delete(budgetReservations).where(eq(budgetReservations.orgId, orgId));
      await db.delete(budgetEnvelopes).where(eq(budgetEnvelopes.orgId, orgId));
      await db.delete(runRefs).where(eq(runRefs.orgId, orgId));
    }
    await db.delete(workflowRuns).where(eq(workflowRuns.orgId, ORG));
    await db.delete(workflowDocuments).where(eq(workflowDocuments.orgId, ORG));
    await db.delete(workflows).where(eq(workflows.orgId, ORG));
    await db.delete(agentTasks).where(eq(agentTasks.orgId, ORG));
  });

  async function rootRun(
    capabilities: readonly string[] = ["a.read", "b.write", "c.apply"],
    orgId: string = ORG,
  ): Promise<RunRefRow> {
    rootCounter += 1;
    return createRunRef(db, {
      orgId,
      kind: "workflow",
      actor: { userId: `user-${rootCounter}`, channel: "internal", grantId: "grant-root" },
      authority: authorityFor(capabilities),
    });
  }

  async function childRun(
    parent: RunRefRow,
    capabilities: readonly string[] = parent.effectiveCaps ?? [],
  ): Promise<RunRefRow> {
    return createRunRef(db, {
      orgId: parent.orgId,
      kind: "agent",
      parentRunId: parent.id,
      actor: {
        userId: parent.actorUserId,
        channel: "internal",
        agent: { kind: "internal", id: "site_builder" },
      },
      agentType: "site_builder",
      authority: authorityFor(capabilities),
    });
  }

  async function envelopeFor(runId: string): Promise<BudgetEnvelopeRow> {
    const envelope = await getBudgetEnvelope(db, { orgId: ORG, runId });
    if (!envelope) throw new Error(`missing envelope for ${runId}`);
    return envelope;
  }

  it("creates a root run ref with the actor, grant, channel and snapshot", async () => {
    const run = await rootRun();
    expect(run).toMatchObject({
      orgId: ORG,
      kind: "workflow",
      rootRunId: run.id,
      parentRunId: null,
      depth: 0,
      actorUserId: expect.stringMatching(/^user-/),
      actorAgentKind: null,
      actorAgentId: null,
      grantId: "grant-root",
      channel: "internal",
    });
    expect(run.effectiveCaps).toEqual(["a.read", "b.write", "c.apply"]);
  });

  it("creates the root or child envelope with the run when a budget is supplied", async () => {
    const root = await createRunRef(db, {
      orgId: ORG,
      kind: "workflow",
      actor: { userId: "user-budget", channel: "internal" },
      authority: authorityFor(["a.read"]),
      budget: { tokenLimit: 100 },
    });
    const rootEnvelope = await envelopeFor(root.id);
    expect(rootEnvelope.tokenLimit).toBe(100);
    expect(rootEnvelope.parentEnvelopeId).toBeNull();
    const child = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      parentRunId: root.id,
      actor: { channel: "internal", agent: { kind: "internal", id: "site_builder" } },
      authority: authorityFor(["a.read"]),
      budget: { tokenLimit: 50 },
    });
    const childEnvelope = await envelopeFor(child.id);
    expect(childEnvelope.tokenLimit).toBe(50);
    expect(childEnvelope.parentEnvelopeId).toBe(rootEnvelope.id);
  });

  it("narrows a child snapshot to a subset of the parent and never widens it", async () => {
    const root = await rootRun(["a.read", "b.write", "c.apply"]);
    const child = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      parentRunId: root.id,
      actor: {
        userId: root.actorUserId,
        channel: "internal",
        agent: { kind: "internal", id: "site_builder" },
      },
      agentType: "site_builder",
      authority: {
        catalogueCapabilities: ["b.write", "c.apply", "d.extra"],
        userPermissions: ["perm.b", "perm.c", "perm.d"],
        channelCapabilities: ["b.write", "c.apply", "d.extra"],
        permissionOf: (capability: string) => PERMISSION_OF[capability],
      },
    });
    expect(child.rootRunId).toBe(root.id);
    expect(child.depth).toBe(1);
    expect(child.effectiveCaps).toEqual(["b.write", "c.apply"]);
    expect(child.effectiveCaps).not.toContain("d.extra");
    expect(child.actorUserId).toBe(root.actorUserId);
    expect(
      (await checkRunCapability(db, { orgId: ORG, runId: child.id, capability: "b.write" }))
        .allowed,
    ).toBe(true);
    expect(
      await checkRunCapability(db, { orgId: ORG, runId: child.id, capability: "d.extra" }),
    ).toMatchObject({ allowed: false, reason: "capability_not_granted" });
    expect(
      await checkRunCapability(db, { orgId: ORG, runId: child.id, capability: "a.read" }),
    ).toMatchObject({ allowed: false, reason: "capability_not_granted" });
  });

  it("refuses a parent in another organization with the same not-found answer", async () => {
    const root = await rootRun(undefined, ORG);
    await expect(
      createRunRef(db, {
        orgId: OTHER_ORG,
        kind: "agent",
        parentRunId: root.id,
        actor: { userId: "user-other", channel: "internal" },
        authority: authorityFor(["a.read"]),
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_PARENT_NOT_FOUND" });
  });

  it("enforces the run-tree depth cap", async () => {
    let run = await rootRun();
    for (let depth = 1; depth <= 5; depth += 1) {
      run = await childRun(run);
      expect(run.depth).toBe(depth);
    }
    await expect(childRun(run)).rejects.toMatchObject({ code: "RUN_TREE_DEPTH_EXCEEDED" });
  });

  it("fails an old run without an authority snapshot closed", async () => {
    const oldRunId = randomUUID();
    await db.insert(runRefs).values({
      id: oldRunId,
      orgId: ORG,
      kind: "workflow",
      rootRunId: oldRunId,
      depth: 0,
      channel: "internal",
      effectiveCaps: null,
    });
    await expect(
      checkRunCapability(db, { orgId: ORG, runId: oldRunId, capability: "a.read" }),
    ).resolves.toMatchObject({ allowed: false, reason: "authority_snapshot_missing" });
    await expect(
      createRunRef(db, {
        orgId: ORG,
        kind: "agent",
        parentRunId: oldRunId,
        actor: { channel: "internal" },
        authority: authorityFor(["a.read"]),
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_PARENT_SNAPSHOT_MISSING" });
  });

  it("backfills legacy ids across cross-org, missing-parent and cycle edges, and is re-run safe", async () => {
    const migrationSql = readFileSync(
      new URL("../../../drizzle/0018_run_tree_budget_envelopes.sql", import.meta.url),
      "utf8",
    );
    const backfills = migrationSql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.includes("INSERT INTO run_refs"));
    expect(backfills).toHaveLength(2);

    const orgWorkflowId = randomUUID();
    const orgDefinitionId = randomUUID();
    const otherWorkflowId = randomUUID();
    const otherDefinitionId = randomUUID();
    const validRoot = randomUUID();
    const validChild = randomUUID();
    const validGrandchild = randomUUID();
    const missingParent = randomUUID();
    const missingChild = randomUUID();
    const crossOrgParent = randomUUID();
    const crossOrgChild = randomUUID();
    const crossOrgGrandchild = randomUUID();
    const cycleIds = [randomUUID(), randomUUID(), randomUUID()].sort();
    const cycleMin = cycleIds[0] as string;
    const cycleMid = cycleIds[1] as string;
    const cycleMax = cycleIds[2] as string;
    const humanAgentTask = randomUUID();
    const agentCreatedTask = randomUUID();
    const registrationId = randomUUID();
    const legacyDocument = {
      name: "legacy",
      trigger: { event: "legacy.event" },
      steps: [{ id: "done", kind: "end", params: {} }],
    };

    class Rollback extends Error {}
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(workflows).values([
          { id: orgWorkflowId, orgId: ORG, name: `legacy-${orgWorkflowId}`, createdBy: "legacy" },
          {
            id: otherWorkflowId,
            orgId: OTHER_ORG,
            name: `legacy-${otherWorkflowId}`,
            createdBy: "legacy",
          },
        ]);
        await tx.insert(workflowDocuments).values([
          {
            id: orgDefinitionId,
            orgId: ORG,
            workflowId: orgWorkflowId,
            name: "legacy",
            version: 1,
            status: "published",
            document: legacyDocument,
            createdBy: "legacy",
          },
          {
            id: otherDefinitionId,
            orgId: OTHER_ORG,
            workflowId: otherWorkflowId,
            name: "legacy",
            version: 1,
            status: "published",
            document: legacyDocument,
            createdBy: "legacy",
          },
        ]);
        const run = (
          id: string,
          orgId: string,
          workflowId: string,
          definitionId: string,
          parentRunId?: string,
        ) => ({
          id,
          orgId,
          workflowId,
          definitionId,
          name: "legacy",
          version: 1,
          driver: "durable" as const,
          ...(parentRunId ? { parentRunId } : {}),
        });
        await tx
          .insert(workflowRuns)
          .values([
            run(validRoot, ORG, orgWorkflowId, orgDefinitionId),
            run(validChild, ORG, orgWorkflowId, orgDefinitionId, validRoot),
            run(validGrandchild, ORG, orgWorkflowId, orgDefinitionId, validChild),
            run(missingChild, ORG, orgWorkflowId, orgDefinitionId, missingParent),
            run(crossOrgChild, ORG, orgWorkflowId, orgDefinitionId, crossOrgParent),
            run(crossOrgGrandchild, ORG, orgWorkflowId, orgDefinitionId, crossOrgChild),
            run(cycleMin, ORG, orgWorkflowId, orgDefinitionId, cycleMid),
            run(cycleMid, ORG, orgWorkflowId, orgDefinitionId, cycleMax),
            run(cycleMax, ORG, orgWorkflowId, orgDefinitionId, cycleMin),
            run(crossOrgParent, OTHER_ORG, otherWorkflowId, otherDefinitionId),
          ]);
        await tx.insert(registeredAgents).values({
          id: registrationId,
          orgId: ORG,
          slug: "legacy-agent",
          label: "Legacy agent",
          ownerUserId: "legacy-owner",
          agentType: "site_builder",
        });
        await tx.insert(agentTasks).values([
          {
            id: humanAgentTask,
            orgId: ORG,
            type: "orchestrate",
            status: "pending",
            prompt: "legacy",
            input: {},
            createdActorType: "human",
            createdActorId: "legacy-user",
          },
          {
            id: agentCreatedTask,
            orgId: ORG,
            type: "orchestrate",
            status: "pending",
            prompt: "legacy",
            input: {},
            registeredAgentId: registrationId,
            createdActorType: "agent",
            createdActorId: "agent-1",
            createdOnBehalfOf: "user-z",
          },
        ]);

        // Run the migration's own backfill statements inside this transaction. Everything is rolled
        // back at the end, so the shared database never keeps synthetic rows.
        for (const statement of backfills) await tx.execute(sql.raw(statement));
        const ids = [
          validRoot,
          validChild,
          validGrandchild,
          missingChild,
          crossOrgChild,
          crossOrgGrandchild,
          cycleMin,
          cycleMid,
          cycleMax,
          humanAgentTask,
          agentCreatedTask,
        ];
        const rows = await tx.select().from(runRefs).where(inArray(runRefs.id, ids));
        const byId = new Map(rows.map((row) => [row.id, row]));
        expect(byId.get(validRoot)).toMatchObject({
          kind: "workflow",
          rootRunId: validRoot,
          parentRunId: null,
          depth: 0,
          channel: "internal",
          effectiveCaps: null,
        });
        expect(byId.get(validChild)).toMatchObject({
          rootRunId: validRoot,
          parentRunId: validRoot,
          depth: 1,
        });
        expect(byId.get(validGrandchild)).toMatchObject({
          rootRunId: validRoot,
          parentRunId: validChild,
          depth: 2,
        });
        // Missing same-org parent: the child is a root; its own descendants keep the in-org link.
        expect(byId.get(missingChild)).toMatchObject({
          rootRunId: missingChild,
          parentRunId: null,
          depth: 0,
        });
        // Direct cross-org parent: not an in-org parent; the same-org child stays a root and its
        // in-org child keeps the immediate parent.
        expect(byId.get(crossOrgChild)).toMatchObject({
          rootRunId: crossOrgChild,
          parentRunId: null,
          depth: 0,
        });
        expect(byId.get(crossOrgGrandchild)).toMatchObject({
          rootRunId: crossOrgChild,
          parentRunId: crossOrgChild,
          depth: 1,
        });
        // Cycle: the smallest id breaks its parent link and becomes the root; the other cycle nodes
        // keep their immediate in-org parent and get depths relative to the root.
        expect(byId.get(cycleMin)).toMatchObject({
          rootRunId: cycleMin,
          parentRunId: null,
          depth: 0,
        });
        expect(byId.get(cycleMid)).toMatchObject({
          rootRunId: cycleMin,
          parentRunId: cycleMax,
          depth: 2,
        });
        expect(byId.get(cycleMax)).toMatchObject({
          rootRunId: cycleMin,
          parentRunId: cycleMin,
          depth: 1,
        });
        expect(byId.get(humanAgentTask)).toMatchObject({
          kind: "agent",
          rootRunId: humanAgentTask,
          depth: 0,
          actorUserId: "legacy-user",
          actorAgentKind: null,
          effectiveCaps: null,
        });
        expect(byId.get(agentCreatedTask)).toMatchObject({
          kind: "agent",
          actorUserId: "user-z",
          actorAgentKind: "internal",
          actorAgentId: "agent-1",
          agentType: "site_builder",
          effectiveCaps: null,
        });

        for (const statement of backfills) await tx.execute(sql.raw(statement));
        const rowsAgain = await tx.select().from(runRefs).where(inArray(runRefs.id, ids));
        expect(rowsAgain).toHaveLength(rows.length);
        for (const row of rows) {
          expect(rowsAgain.find((again) => again.id === row.id)).toEqual(row);
        }
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await getRunRef(db, ORG, validRoot)).toBeNull();
    expect(await getRunRef(db, ORG, missingChild)).toBeNull();
    expect(await getRunRef(db, ORG, crossOrgChild)).toBeNull();
    expect(await getRunRef(db, OTHER_ORG, crossOrgParent)).toBeNull();
  });

  it("refuses a child budget envelope larger than the parent's", async () => {
    const root = await rootRun();
    const rootEnvelope = await createRootBudgetEnvelope(db, {
      orgId: ORG,
      runId: root.id,
      tokenLimit: 100,
    });
    const child = await childRun(root);
    await expect(
      createChildBudgetEnvelope(db, { orgId: ORG, runId: child.id, tokenLimit: 150 }),
    ).rejects.toMatchObject({ code: "BUDGET_CHILD_LIMIT_EXCEEDS_PARENT" });
    const childEnvelope = await createChildBudgetEnvelope(db, {
      orgId: ORG,
      runId: child.id,
      tokenLimit: 100,
    });
    expect(childEnvelope.parentEnvelopeId).toBe(rootEnvelope.id);
  });

  it("will not let a child reserve beyond the parent's remainder", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const child = await childRun(root);
    await createChildBudgetEnvelope(db, { orgId: ORG, runId: child.id, tokenLimit: 100 });

    await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `root-reserve-${randomUUID()}`,
      tokens: 70,
    });
    await expect(
      reserveBudget(db, {
        orgId: ORG,
        runId: child.id,
        idempotencyKey: `child-too-much-${randomUUID()}`,
        tokens: 40,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    await reserveBudget(db, {
      orgId: ORG,
      runId: child.id,
      idempotencyKey: `child-fits-${randomUUID()}`,
      tokens: 30,
    });

    expect((await envelopeFor(root.id)).tokenReserved).toBe(100);
    expect((await envelopeFor(child.id)).tokenReserved).toBe(30);
    await expect(
      reserveBudget(db, {
        orgId: ORG,
        runId: child.id,
        idempotencyKey: `child-any-more-${randomUUID()}`,
        tokens: 1,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  });

  it("cannot overspend when concurrent reserves race for the same envelope", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        reserveBudget(db, {
          orgId: ORG,
          runId: root.id,
          idempotencyKey: `concurrent-${randomUUID()}`,
          tokens: 30,
        }),
      ),
    );
    const fulfilled = attempts.filter((attempt) => attempt.status === "fulfilled");
    const rejected = attempts.filter((attempt) => attempt.status === "rejected");
    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(7);
    for (const attempt of rejected) {
      expect((attempt as PromiseRejectedResult).reason).toMatchObject({ code: "BUDGET_EXCEEDED" });
    }
    const envelope = await envelopeFor(root.id);
    expect(envelope.tokenReserved).toBe(90);
    expect(envelope.tokenSpent).toBe(0);
  });

  it("enforces a cost limit alongside the token limit", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, {
      orgId: ORG,
      runId: root.id,
      tokenLimit: 100,
      costLimitMicros: 1_000,
    });
    await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `cost-1-${randomUUID()}`,
      tokens: 10,
      costMicros: 600,
    });
    await expect(
      reserveBudget(db, {
        orgId: ORG,
        runId: root.id,
        idempotencyKey: `cost-2-${randomUUID()}`,
        tokens: 10,
        costMicros: 500,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    const envelope = await envelopeFor(root.id);
    expect(envelope.costReservedMicros).toBe(600);
    expect(envelope.tokenReserved).toBe(10);
  });

  it("is idempotent on reserve and consume retries and releases the unused part once", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 200 });
    const key = `idem-${randomUUID()}`;
    const first = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: key,
      tokens: 60,
      provider: "openai",
      model: "gpt-5",
      ref: "model-call-1",
    });
    const retry = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: key,
      tokens: 60,
      provider: "openai",
      model: "gpt-5",
      ref: "model-call-1",
    });
    expect(first.replayed).toBe(false);
    expect(retry.replayed).toBe(true);
    expect(retry.reservation.id).toBe(first.reservation.id);
    expect((await envelopeFor(root.id)).tokenReserved).toBe(60);

    const consumed = await consumeBudget(db, {
      orgId: ORG,
      reservationId: first.reservation.id,
      tokens: 40,
    });
    const consumedRetry = await consumeBudget(db, {
      orgId: ORG,
      reservationId: first.reservation.id,
      tokens: 40,
    });
    expect(consumed.replayed).toBe(false);
    expect(consumedRetry.replayed).toBe(true);
    const envelope = await envelopeFor(root.id);
    // `consume` releases the unused part of the hold in the same transaction.
    expect(envelope.tokenReserved).toBe(0);
    expect(envelope.tokenSpent).toBe(40);

    const [reservation] = await db
      .select()
      .from(budgetReservations)
      .where(
        and(eq(budgetReservations.orgId, ORG), eq(budgetReservations.id, first.reservation.id)),
      );
    expect(reservation).toMatchObject({
      status: "consumed",
      tokensReserved: 60,
      tokensConsumed: 40,
      tokensReleased: 20,
    });
    const ledger = await db
      .select()
      .from(budgetLedger)
      .where(
        and(eq(budgetLedger.orgId, ORG), eq(budgetLedger.reservationId, first.reservation.id)),
      );
    expect(ledger.map((row) => [row.kind, row.tokens]).sort()).toEqual([
      ["consume", 40],
      ["release", 20],
      ["reserve", 60],
    ]);

    // A caller's cleanup release after a consume is a no-op; it must not release the unused part twice.
    const afterConsume = await releaseBudget(db, {
      orgId: ORG,
      reservationId: first.reservation.id,
    });
    expect(afterConsume.replayed).toBe(true);
    expect(afterConsume.reservation.status).toBe("consumed");
    expect((await envelopeFor(root.id)).tokenReserved).toBe(0);
  });

  it("releases an unused reservation exactly once under a concurrent release race", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const reserved = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `release-${randomUUID()}`,
      tokens: 50,
    });
    const [first, second] = await Promise.all([
      releaseBudget(db, { orgId: ORG, reservationId: reserved.reservation.id }),
      releaseBudget(db, { orgId: ORG, reservationId: reserved.reservation.id }),
    ]);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    const third = await releaseBudget(db, {
      orgId: ORG,
      reservationId: reserved.reservation.id,
    });
    expect(third.replayed).toBe(true);
    expect((await envelopeFor(root.id)).tokenReserved).toBe(0);
    const [reservation] = await db
      .select()
      .from(budgetReservations)
      .where(eq(budgetReservations.id, reserved.reservation.id));
    expect(reservation).toMatchObject({ status: "released", tokensReleased: 50 });
    const ledger = await db
      .select()
      .from(budgetLedger)
      .where(
        and(
          eq(budgetLedger.orgId, ORG),
          eq(budgetLedger.reservationId, reserved.reservation.id),
          eq(budgetLedger.kind, "release"),
        ),
      );
    expect(ledger).toHaveLength(1);
  });

  it("runs the live revocation hook after the snapshot and fails closed on a throw", async () => {
    const run = await rootRun(["a.read"]);
    let calls = 0;
    const allowed = await checkRunCapability(db, {
      orgId: ORG,
      runId: run.id,
      capability: "a.read",
      liveCheck: async (hookInput) => {
        calls += 1;
        expect(hookInput.run.actorUserId).toBe(run.actorUserId);
        expect(hookInput.run.grantId).toBe("grant-root");
        expect(Object.isFrozen(hookInput.run)).toBe(true);
        return true;
      },
    });
    expect(allowed.allowed).toBe(true);
    expect(calls).toBe(1);
    expect(
      await checkRunCapability(db, {
        orgId: ORG,
        runId: run.id,
        capability: "a.read",
        liveCheck: async () => false,
      }),
    ).toMatchObject({ allowed: false, reason: "revoked" });
    expect(
      await checkRunCapability(db, {
        orgId: ORG,
        runId: run.id,
        capability: "a.read",
        liveCheck: async () => {
          throw new Error("authority lookup failed");
        },
      }),
    ).toMatchObject({ allowed: false, reason: "revocation_check_failed" });
    expect(
      await checkRunCapability(db, { orgId: ORG, runId: randomUUID(), capability: "a.read" }),
    ).toEqual({ allowed: false, reason: "run_not_found" });
  });

  it("refuses maxDepth above the shared cap and accepts a narrower cap", async () => {
    const root = await rootRun();
    await expect(
      createRunRef(db, {
        orgId: ORG,
        kind: "agent",
        parentRunId: root.id,
        actor: { channel: "internal" },
        authority: authorityFor(["a.read"]),
        maxDepth: DEFAULT_MAX_RUN_DEPTH + 1,
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_MAX_DEPTH_WIDENING" });
    const child = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      parentRunId: root.id,
      actor: { channel: "internal" },
      authority: authorityFor(["a.read"]),
      maxDepth: 1,
    });
    expect(child.depth).toBe(1);
    await expect(
      createRunRef(db, {
        orgId: ORG,
        kind: "agent",
        parentRunId: child.id,
        actor: { channel: "internal" },
        authority: authorityFor(["a.read"]),
        maxDepth: 1,
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_DEPTH_EXCEEDED" });
  });

  it("forces user and grant inheritance and treats a supplied actor.agent as one identity", async () => {
    const parent = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      actor: {
        userId: "user-parent",
        channel: "internal",
        grantId: "grant-parent",
        agent: { kind: "internal", id: "parent-agent" },
      },
      authority: authorityFor(["a.read"]),
    });
    await expect(
      createRunRef(db, {
        orgId: ORG,
        kind: "agent",
        parentRunId: parent.id,
        actor: { userId: "user-other", channel: "internal" },
        authority: authorityFor(["a.read"]),
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_USER_CHANGE" });
    await expect(
      createRunRef(db, {
        orgId: ORG,
        kind: "agent",
        parentRunId: parent.id,
        actor: { userId: "user-parent", channel: "internal", grantId: "grant-other" },
        authority: authorityFor(["a.read"]),
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_GRANT_CHANGE" });
    const partial = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      parentRunId: parent.id,
      actor: { channel: "internal", agent: { kind: "external" } },
      authority: authorityFor(["a.read"]),
    });
    expect(partial).toMatchObject({
      actorUserId: "user-parent",
      actorAgentKind: "external",
      actorAgentId: null,
      grantId: "grant-parent",
    });
    const sameGrant = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      parentRunId: parent.id,
      actor: { channel: "internal", grantId: "grant-parent" },
      authority: authorityFor(["a.read"]),
    });
    expect(sameGrant.grantId).toBe("grant-parent");
    const inherited = await createRunRef(db, {
      orgId: ORG,
      kind: "agent",
      parentRunId: parent.id,
      actor: { channel: "internal" },
      authority: authorityFor(["a.read"]),
    });
    expect(inherited).toMatchObject({
      actorUserId: "user-parent",
      actorAgentKind: "internal",
      actorAgentId: "parent-agent",
      grantId: "grant-parent",
    });
  });

  it("keeps a supplied public id, validates registeredAgentId and maps duplicate ids to typed conflicts", async () => {
    const id = randomUUID();
    const run = await createRunRef(db, {
      id,
      orgId: ORG,
      kind: "workflow",
      actor: { userId: "user-id", channel: "internal" },
      authority: authorityFor(["a.read"]),
    });
    expect(run.id).toBe(id);
    await expect(
      createRunRef(db, {
        id,
        orgId: ORG,
        kind: "workflow",
        actor: { userId: "user-id", channel: "internal" },
        authority: authorityFor(["a.read"]),
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_ID_CONFLICT" });
    await expect(
      createRunRef(db, {
        orgId: ORG,
        kind: "agent",
        actor: { userId: "user-id", channel: "internal" },
        authority: authorityFor(["a.read"]),
        registeredAgentId: "not-a-uuid",
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_INVALID_ID" });
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 10 });
    await expect(
      createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 10 }),
    ).rejects.toMatchObject({ code: "BUDGET_ENVELOPE_EXISTS" });
  });

  it("composes child creation and budget mutations inside one transaction", async () => {
    const root = await rootRun();
    const childId = randomUUID();
    const composed = await db.transaction(async (tx) => {
      await createRootBudgetEnvelopeTx(tx, { orgId: ORG, runId: root.id, tokenLimit: 100 });
      const created = await createRunRefTx(tx, {
        id: childId,
        orgId: ORG,
        kind: "agent",
        parentRunId: root.id,
        actor: { channel: "internal", agent: { kind: "internal", id: "site_builder" } },
        authority: authorityFor(["a.read"]),
      });
      await createChildBudgetEnvelopeTx(tx, { orgId: ORG, runId: created.id, tokenLimit: 50 });
      const held = await reserveBudgetTx(tx, {
        orgId: ORG,
        runId: created.id,
        idempotencyKey: `tx-${randomUUID()}`,
        tokens: 40,
      });
      const consumed = await consumeBudgetTx(tx, {
        orgId: ORG,
        reservationId: held.reservation.id,
        tokens: 30,
      });
      const heldAgain = await reserveBudgetTx(tx, {
        orgId: ORG,
        runId: created.id,
        idempotencyKey: `tx-2-${randomUUID()}`,
        tokens: 20,
      });
      const released = await releaseBudgetTx(tx, {
        orgId: ORG,
        reservationId: heldAgain.reservation.id,
      });
      return { created, consumed, released };
    });
    expect(composed.created.id).toBe(childId);
    expect(composed.consumed.reservation.status).toBe("consumed");
    expect(composed.released.reservation.status).toBe("released");
    expect(await envelopeFor(childId)).toMatchObject({ tokenReserved: 0, tokenSpent: 30 });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 30 });
  });

  it("rolls a child's consume and release up to its ancestors", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 1_000 });
    const child = await childRun(root);
    await createChildBudgetEnvelope(db, { orgId: ORG, runId: child.id, tokenLimit: 1_000 });
    const held = await reserveBudget(db, {
      orgId: ORG,
      runId: child.id,
      idempotencyKey: `roll-${randomUUID()}`,
      tokens: 100,
    });
    expect((await envelopeFor(root.id)).tokenReserved).toBe(100);
    expect((await envelopeFor(child.id)).tokenReserved).toBe(100);
    await consumeBudget(db, {
      orgId: ORG,
      reservationId: held.reservation.id,
      tokens: 60,
    });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 60 });
    expect(await envelopeFor(child.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 60 });
    const heldAgain = await reserveBudget(db, {
      orgId: ORG,
      runId: child.id,
      idempotencyKey: `roll-2-${randomUUID()}`,
      tokens: 50,
    });
    expect((await envelopeFor(root.id)).tokenReserved).toBe(50);
    await releaseBudget(db, {
      orgId: ORG,
      reservationId: heldAgain.reservation.id,
    });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 60 });
    expect(await envelopeFor(child.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 60 });
  });

  it("accepts actual overage only when ancestors have room and leaves the hold when they do not", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const acceptedHold = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `over-accept-${randomUUID()}`,
      tokens: 60,
    });
    const accepted = await consumeBudget(db, {
      orgId: ORG,
      reservationId: acceptedHold.reservation.id,
      tokens: 80,
    });
    expect(accepted.replayed).toBe(false);
    expect(accepted.reservation).toMatchObject({
      status: "consumed",
      tokensConsumed: 80,
      tokensReleased: 0,
    });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 80 });

    const rejectedHold = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `over-reject-${randomUUID()}`,
      tokens: 10,
    });
    await expect(
      consumeBudget(db, {
        orgId: ORG,
        reservationId: rejectedHold.reservation.id,
        tokens: 30,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 10, tokenSpent: 80 });
    const [stillHeld] = await db
      .select()
      .from(budgetReservations)
      .where(eq(budgetReservations.id, rejectedHold.reservation.id));
    expect(stillHeld).toMatchObject({ status: "held" });
    await releaseBudget(db, { orgId: ORG, reservationId: rejectedHold.reservation.id });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 0, tokenSpent: 80 });
  });

  it("does not expose another org's envelope or reservation through reserve/consume/release", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const held = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `cross-${randomUUID()}`,
      tokens: 10,
    });
    await expect(
      reserveBudget(db, {
        orgId: OTHER_ORG,
        runId: root.id,
        idempotencyKey: `cross-other-${randomUUID()}`,
        tokens: 5,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_ENVELOPE_NOT_FOUND" });
    await expect(
      consumeBudget(db, {
        orgId: OTHER_ORG,
        reservationId: held.reservation.id,
        tokens: 5,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_RESERVATION_NOT_FOUND" });
    await expect(
      releaseBudget(db, { orgId: OTHER_ORG, reservationId: held.reservation.id }),
    ).rejects.toMatchObject({ code: "BUDGET_RESERVATION_NOT_FOUND" });
    expect(await envelopeFor(root.id)).toMatchObject({ tokenReserved: 10, tokenSpent: 0 });
  });

  it("conflicts on a reused key, refuses a settled replay and trims the idempotency key", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const key = `trim-${randomUUID()}`;
    const held = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: `  ${key}  `,
      tokens: 10,
    });
    await expect(
      reserveBudget(db, {
        orgId: ORG,
        runId: root.id,
        idempotencyKey: key,
        tokens: 20,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_IDEMPOTENCY_CONFLICT" });
    const replayed = await reserveBudget(db, {
      orgId: ORG,
      runId: root.id,
      idempotencyKey: key,
      tokens: 10,
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.reservation.id).toBe(held.reservation.id);
    await consumeBudget(db, {
      orgId: ORG,
      reservationId: held.reservation.id,
      tokens: 10,
    });
    await expect(
      reserveBudget(db, {
        orgId: ORG,
        runId: root.id,
        idempotencyKey: key,
        tokens: 10,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_RESERVATION_ALREADY_SETTLED" });
  });

  it("serialises sibling envelopes racing for the parent remainder", async () => {
    const root = await rootRun();
    await createRootBudgetEnvelope(db, { orgId: ORG, runId: root.id, tokenLimit: 100 });
    const childA = await childRun(root);
    const childB = await childRun(root);
    await createChildBudgetEnvelope(db, { orgId: ORG, runId: childA.id, tokenLimit: 100 });
    await createChildBudgetEnvelope(db, { orgId: ORG, runId: childB.id, tokenLimit: 100 });
    const attempts = await Promise.allSettled([
      reserveBudget(db, {
        orgId: ORG,
        runId: childA.id,
        idempotencyKey: `sibling-a-${randomUUID()}`,
        tokens: 60,
      }),
      reserveBudget(db, {
        orgId: ORG,
        runId: childB.id,
        idempotencyKey: `sibling-b-${randomUUID()}`,
        tokens: 60,
      }),
    ]);
    const fulfilled = attempts.filter((attempt) => attempt.status === "fulfilled");
    const rejected = attempts.filter((attempt) => attempt.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
    expect((await envelopeFor(root.id)).tokenReserved).toBe(60);
    const childReserved =
      (await envelopeFor(childA.id)).tokenReserved + (await envelopeFor(childB.id)).tokenReserved;
    expect(childReserved).toBe(60);
  });

  it("rejects an envelope update that would break the reserved+spent limit CHECK", async () => {
    const root = await rootRun();
    const envelope = await createRootBudgetEnvelope(db, {
      orgId: ORG,
      runId: root.id,
      tokenLimit: 10,
    });
    await expect(
      db
        .update(budgetEnvelopes)
        .set({ tokenReserved: 11 })
        .where(eq(budgetEnvelopes.id, envelope.id)),
    ).rejects.toThrow();
    expect((await envelopeFor(root.id)).tokenReserved).toBe(0);
  });
});
