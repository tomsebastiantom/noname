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
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { agentTasks } from "../agent/schema";
import { workflowDocuments, workflowRuns, workflows } from "../workflows/schema";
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
  createChildBudgetEnvelope,
  createRootBudgetEnvelope,
  createRunRef,
  getBudgetEnvelope,
  getRunRef,
  releaseBudget,
  reserveBudget,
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

  it("refuses a parent in another organization", async () => {
    const root = await rootRun(undefined, ORG);
    await expect(
      createRunRef(db, {
        orgId: OTHER_ORG,
        kind: "agent",
        parentRunId: root.id,
        actor: { userId: "user-other", channel: "internal" },
        authority: authorityFor(["a.read"]),
      }),
    ).rejects.toMatchObject({ code: "RUN_TREE_CROSS_ORG_PARENT" });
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

  it("backfills existing workflow and agent ids with a null snapshot", async () => {
    const migrationSql = readFileSync(
      new URL("../../../drizzle/0018_run_tree_budget_envelopes.sql", import.meta.url),
      "utf8",
    );
    const backfills = migrationSql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.includes("INSERT INTO run_refs"));
    expect(backfills).toHaveLength(2);

    const workflowId = randomUUID();
    const definitionId = randomUUID();
    const legacyRoot = randomUUID();
    const legacyChild = randomUUID();
    await db.insert(workflows).values({
      id: workflowId,
      orgId: ORG,
      name: `legacy-${workflowId}`,
      createdBy: "legacy",
    });
    await db.insert(workflowDocuments).values({
      id: definitionId,
      orgId: ORG,
      workflowId,
      name: "legacy",
      version: 1,
      status: "published",
      document: {
        name: "legacy",
        trigger: { event: "legacy.event" },
        steps: [{ id: "done", kind: "end", params: {} }],
      },
      createdBy: "legacy",
    });
    await db.insert(workflowRuns).values([
      {
        id: legacyRoot,
        orgId: ORG,
        workflowId,
        definitionId,
        name: "legacy",
        version: 1,
        driver: "durable",
      },
      {
        id: legacyChild,
        orgId: ORG,
        workflowId,
        definitionId,
        name: "legacy",
        version: 1,
        driver: "durable",
        parentRunId: legacyRoot,
      },
    ]);
    const legacyAgentTask = randomUUID();
    await db.insert(agentTasks).values({
      id: legacyAgentTask,
      orgId: ORG,
      type: "orchestrate",
      status: "pending",
      prompt: "legacy",
      input: {},
      createdActorType: "human",
      createdActorId: "legacy-user",
    });

    // Running the migration's own backfill statements again on a live schema proves the same SQL
    // that upgrades the shared database maps existing public ids, links and actor columns.
    for (const statement of backfills) {
      await db.execute(sql.raw(statement));
    }

    const rootRef = await getRunRef(db, ORG, legacyRoot);
    const childRef = await getRunRef(db, ORG, legacyChild);
    const agentRef = await getRunRef(db, ORG, legacyAgentTask);
    expect(rootRef).toMatchObject({
      kind: "workflow",
      depth: 0,
      channel: "internal",
      effectiveCaps: null,
    });
    expect(rootRef?.rootRunId).toBe(legacyRoot);
    expect(childRef?.rootRunId).toBe(legacyRoot);
    expect(childRef?.parentRunId).toBe(legacyRoot);
    expect(childRef?.depth).toBe(1);
    expect(childRef?.effectiveCaps).toBeNull();
    expect(agentRef).toMatchObject({
      kind: "agent",
      depth: 0,
      actorUserId: "legacy-user",
      effectiveCaps: null,
    });
    expect(agentRef?.rootRunId).toBe(legacyAgentTask);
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
      liveCheck: async () => {
        calls += 1;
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
});
