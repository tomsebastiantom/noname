/**
 * The parked-parent crash-recovery query against a real Postgres — the only place its jsonb/LEFT JOIN predicate and the
 * lease-reclaim rule can be proved. The domain's unit tests run on the memory store, whose mirror is a re-statement of
 * these queries; this file is what keeps the two honest.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied — the repo's unit tests never touch a
 * database. Run:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/workflows/store.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import type { WorkflowRunRow } from "./ports";
import { SUBFLOW_LINK_FACT } from "./runner";
import { createWorkflowPostgresStore } from "./store";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-workflows-recovery-${randomUUID()}`;
const T0 = new Date("2026-12-07T12:00:00.000Z");

describe.skipIf(!databaseUrl)("workflow store: parked-parent recovery", () => {
  let db: Database;
  let store: ReturnType<typeof createWorkflowPostgresStore>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createWorkflowPostgresStore(db);
  });

  afterAll(async () => {
    // The org id is unique per run, so a cleanup failure cannot poison another run. Workflow rows are FK owners of
    // both the documents and the runs, so they go last.
    await db.execute(
      `delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = '${ORG}')`,
    );
    await db.execute(`delete from workflow_runs where org_id = '${ORG}'`);
    await db.execute(`delete from workflow_documents where org_id = '${ORG}'`);
    await db.execute(`delete from workflows where org_id = '${ORG}'`);
  });

  /** A run in the shape a `workflow` step leaves behind: waiting, with whatever park facts the case needs. */
  async function waitingRun(input: {
    name: string;
    currentStep: string;
    facts?: Record<string, unknown>;
    nextStepAt?: Date | null;
    parentRunId?: string;
    parentStepId?: string;
  }): Promise<WorkflowRunRow> {
    // Every run belongs to a real workflow row and pins one of its document versions (FKs since 0004). The fixture
    // authors a one-step workflow per run: the test only cares about the run's state, not about its document body.
    const owned = await store.createWorkflow({
      orgId: ORG,
      name: input.name,
      document: {
        name: input.name,
        trigger: { event: "order.paid" },
        steps: [{ id: "done", kind: "end", params: {} }],
      },
      createdBy: "e2e",
    });
    const definition = owned.versions[0];
    if (!definition) throw new Error("createWorkflow returned no draft");
    const created = await store.createRun({
      orgId: ORG,
      workflowId: owned.id,
      definitionId: definition.id,
      name: input.name,
      version: 1,
      driver: "durable",
      currentStep: input.currentStep,
      input: {},
      ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
      ...(input.parentStepId ? { parentStepId: input.parentStepId } : {}),
    });
    const waiting: WorkflowRunRow = {
      ...created,
      status: "waiting",
      currentStep: input.currentStep,
      nextStepAt: input.nextStepAt ?? null,
      awaitedEvent: null,
      facts: input.facts ?? {},
    };
    await store.saveRun(waiting);
    return waiting;
  }

  function parkedParent(
    child: Pick<WorkflowRunRow, "id">,
    stepId = "call",
  ): Record<string, unknown> {
    return { [SUBFLOW_LINK_FACT]: { [stepId]: { childRunId: child.id, name: "child" } } };
  }

  it("returns a parent whose linked child is terminal", async () => {
    const parent = await waitingRun({ name: "parent", currentStep: "call" });
    const child = await waitingRun({
      name: "child",
      currentStep: "done",
      parentRunId: parent.id,
      parentStepId: "call",
    });
    await store.saveRun({ ...child, status: "done", currentStep: null, finishedAt: T0 });
    await store.saveRun({ ...parent, facts: parkedParent(child) });

    const found = await store.listParkedParentsOfTerminalChildren(100);
    expect(found.map((run) => run.id)).toContain(parent.id);
    // The link survives the round trip, which is what the executor reads next.
    expect(found.find((run) => run.id === parent.id)?.facts).toMatchObject(parkedParent(child));
  });

  it("returns a parent whose linked child row is gone", async () => {
    const parent = await waitingRun({
      name: "parent-missing-child",
      currentStep: "call",
      facts: parkedParent({ id: randomUUID() }),
    });

    const found = await store.listParkedParentsOfTerminalChildren(100);
    expect(found.map((run) => run.id)).toContain(parent.id);
  });

  it("does not return a parent whose child is still active", async () => {
    const parent = await waitingRun({ name: "parent-live-child", currentStep: "call" });
    const child = await waitingRun({
      name: "child-live",
      currentStep: "paid",
      nextStepAt: new Date(T0.getTime() + 3_600_000),
      parentRunId: parent.id,
      parentStepId: "call",
    });
    await store.saveRun({ ...parent, facts: parkedParent(child) });

    const found = await store.listParkedParentsOfTerminalChildren(100);
    expect(found.map((run) => run.id)).not.toContain(parent.id);
  });

  it("does not return a parent whose link is absent at its current step", async () => {
    const parent = await waitingRun({
      name: "parent-absent-link",
      currentStep: "call",
      facts: { [SUBFLOW_LINK_FACT]: { other: { childRunId: randomUUID(), name: "child" } } },
    });

    const found = await store.listParkedParentsOfTerminalChildren(100);
    // Excluded on purpose: settling it would re-enter the step in `start` mode and could create a second child.
    expect(found.map((run) => run.id)).not.toContain(parent.id);
  });

  it("returns a parent whose link is present but unreadable, so the executor can fail it safely", async () => {
    const parent = await waitingRun({
      name: "parent-corrupt-link",
      currentStep: "call",
      facts: { [SUBFLOW_LINK_FACT]: { call: "garbage" } },
    });

    const found = await store.listParkedParentsOfTerminalChildren(100);
    expect(found.map((run) => run.id)).toContain(parent.id);
  });

  it("reclaims an expired lease as due, and restarts the deadline", async () => {
    const run = await waitingRun({ name: "claimed", currentStep: "paid" });
    const claimed = await store.claimRun(ORG, run.id, T0, 1_000);
    expect(claimed).not.toBeNull();
    // The runner's entry save of the tick it died in.
    await store.saveRun({ ...(claimed as WorkflowRunRow), nextStepAt: null });

    const now = new Date(T0.getTime() + 2_000);
    expect(await store.reclaimExpiredLeases(now)).toBeGreaterThanOrEqual(1);
    const reclaimed = await store.getRun(ORG, run.id);
    expect(reclaimed?.status).toBe("waiting");
    expect(reclaimed?.leaseToken).toBeNull();
    expect(reclaimed?.nextStepAt?.getTime()).toBe(now.getTime());
  });

  it("reclaims a running row that holds no lease (the crash shape every entry point now avoids)", async () => {
    const run = await waitingRun({ name: "unleased", currentStep: "paid" });
    const claimed = await store.claimRun(ORG, run.id, T0, 60_000);
    if (!claimed) throw new Error("expected the claim");
    // saveRun never writes the lease columns, so this shape needs SQL — exactly the pre-claim crash it repairs.
    await db.execute(
      `update workflow_runs set status = 'running', lease_token = null, lease_expires_at = null,
         next_step_at = null where id = '${run.id}'`,
    );

    expect(await store.reclaimExpiredLeases(new Date(T0.getTime() + 1_000))).toBeGreaterThanOrEqual(
      1,
    );
    const reclaimed = await store.getRun(ORG, run.id);
    expect(reclaimed?.status).toBe("waiting");
    expect(reclaimed?.nextStepAt).not.toBeNull();
  });

  it("scopes the waiting backlog to the requested org", async () => {
    const otherOrg = `${ORG}-backlog-${randomUUID()}`;
    try {
      const before = await store.backlog(ORG, T0);
      const owned = await store.createWorkflow({
        orgId: otherOrg,
        name: "backlog-other",
        document: {
          name: "backlog-other",
          trigger: { event: "store.request" },
          steps: [{ id: "done", kind: "end", params: {} }],
        },
        createdBy: "e2e",
      });
      const definition = owned.versions[0];
      if (!definition) throw new Error("createWorkflow returned no draft");
      const created = await store.createRun({
        orgId: otherOrg,
        workflowId: owned.id,
        definitionId: definition.id,
        name: "backlog-other",
        version: 1,
        driver: "durable",
        currentStep: "done",
        input: {},
      });
      await store.saveRun({ ...created, status: "waiting", nextStepAt: T0 });

      await expect(store.backlog(ORG, T0)).resolves.toEqual(before);
      await expect(store.backlog(otherOrg, T0)).resolves.toEqual({
        waiting: 1,
        due: 1,
        oldestWaitingAt: T0,
        parkedOnChild: 0,
        parkedOnAgent: 0,
      });
    } finally {
      await db.execute(
        `delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = '${otherOrg}')`,
      );
      await db.execute(`delete from workflow_runs where org_id = '${otherOrg}'`);
      await db.execute(`delete from workflow_documents where org_id = '${otherOrg}'`);
      await db.execute(`delete from workflows where org_id = '${otherOrg}'`);
    }
  });
});

/**
 * The scoped-event query (A3), against a real Postgres.
 *
 * `deliverEvent(…, workflow)` is the security fix that keeps a scoped token from advancing another workflow's waits.
 * The memory store proves the *semantics*; this file is the only place the SQL predicate and its jsonb comparison are
 * executed, and a mirror that quietly stopped filtering would otherwise pass every unit test.
 */
describe.skipIf(!databaseUrl)("workflow store: scoped event delivery", () => {
  const SCOPED_ORG = `e2e-workflows-scoped-${randomUUID()}`;
  let db: Database;
  let store: ReturnType<typeof createWorkflowPostgresStore>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createWorkflowPostgresStore(db);
  });

  afterAll(async () => {
    await db.execute(
      `delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = '${SCOPED_ORG}')`,
    );
    await db.execute(`delete from workflow_runs where org_id = '${SCOPED_ORG}'`);
    await db.execute(`delete from workflow_documents where org_id = '${SCOPED_ORG}'`);
    await db.execute(`delete from workflows where org_id = '${SCOPED_ORG}'`);
  });

  /**
   * A run parked on `payment.succeeded` (no correlation key), as the service leaves it. The workflow id is the scope
   * the event query filters by now — a display name is a label, never an identity (identity Option A).
   */
  async function awaitingRun(name: string): Promise<{ run: WorkflowRunRow; workflowId: string }> {
    const owned = await store.createWorkflow({
      orgId: SCOPED_ORG,
      name,
      document: {
        name,
        trigger: { event: "payment.succeeded" },
        steps: [{ id: "paid", kind: "end", params: {} }],
      },
      createdBy: "e2e",
    });
    const definition = owned.versions[0];
    if (!definition) throw new Error("createWorkflow returned no draft");
    const created = await store.createRun({
      orgId: SCOPED_ORG,
      workflowId: owned.id,
      definitionId: definition.id,
      name,
      version: 1,
      driver: "durable",
      currentStep: "paid",
      input: {},
    });
    const waiting: WorkflowRunRow = {
      ...created,
      status: "waiting",
      currentStep: "paid",
      nextStepAt: new Date("2026-12-12T12:00:00.000Z"),
      awaitedEvent: {
        event: "payment.succeeded",
        timeoutAt: "2026-12-12T12:00:00.000Z",
        stepId: "paid",
        onTimeout: null,
        correlationKey: null,
      },
    };
    await store.saveRun(waiting);
    return { run: waiting, workflowId: owned.id };
  }

  it("returns only the named workflow's waiting runs, and all of them when no scope is given", async () => {
    const mine = await awaitingRun("order-thanks");
    const other = await awaitingRun("welcome-series");

    const all = await store.listWaitingForEvent(SCOPED_ORG, "payment.succeeded", null, 50);
    expect(all.map((run) => run.id).sort()).toEqual([mine.run.id, other.run.id].sort());

    const scoped = await store.listWaitingForEvent(
      SCOPED_ORG,
      "payment.succeeded",
      null,
      50,
      mine.workflowId,
    );
    expect(scoped.map((run) => run.id)).toEqual([mine.run.id]);

    const absent = await store.listWaitingForEvent(
      SCOPED_ORG,
      "payment.succeeded",
      null,
      50,
      randomUUID(),
    );
    expect(absent).toEqual([]);
  });

  it("does not cross the tenant boundary even when the id is reused from another tenant's call", async () => {
    const mine = await awaitingRun("order-thanks");
    const otherTenant = await store.listWaitingForEvent(
      `${SCOPED_ORG}-other`,
      "payment.succeeded",
      null,
      50,
      mine.workflowId,
    );
    expect(otherTenant).toEqual([]);
  });
});

/**
 * Two sweepers run concurrently: one transaction holds the top-N due rows, so the other worker's
 * claim must skip those locked rows and still take the next N. A nested `LIMIT` before
 * `FOR UPDATE SKIP LOCKED` would make the second worker skip the same top-N and miss that work.
 */
describe.skipIf(!databaseUrl)("workflow store: concurrent claim locking", () => {
  const ORG = `e2e-workflows-claim-${randomUUID()}`;
  const T0 = new Date("2026-12-08T12:00:00.000Z");
  let db: Database;
  let store: ReturnType<typeof createWorkflowPostgresStore>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createWorkflowPostgresStore(db);
  });

  afterAll(async () => {
    await db.execute(
      `delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = '${ORG}')`,
    );
    await db.execute(`delete from workflow_runs where org_id = '${ORG}'`);
    await db.execute(`delete from workflow_documents where org_id = '${ORG}'`);
    await db.execute(`delete from workflows where org_id = '${ORG}'`);
  });

  it("skips rows locked by another sweeper and still claims beyond the top-N", async () => {
    const owned = await store.createWorkflow({
      orgId: ORG,
      name: "claim-locking",
      document: {
        name: "claim-locking",
        trigger: { event: "order.paid" },
        steps: [{ id: "done", kind: "end", params: {} }],
      },
      createdBy: "e2e",
    });
    const definition = owned.versions[0];
    if (!definition) throw new Error("createWorkflow returned no draft");
    const ids: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const created = await store.createRun({
        orgId: ORG,
        workflowId: owned.id,
        definitionId: definition.id,
        name: "claim-locking",
        version: 1,
        driver: "durable",
        currentStep: "done",
        input: {},
      });
      const due = new Date(T0.getTime() + index * 1_000);
      await store.saveRun({ ...created, status: "waiting", nextStepAt: due });
      ids.push(created.id);
    }

    await db.transaction(async (tx) => {
      // Another sweeper holds the ten oldest due rows while the claim runs.
      await tx.execute(`
        select id from workflow_runs
        where org_id = '${ORG}' and status = 'waiting'
        order by next_step_at asc, started_at asc
        limit 10
        for update
      `);
      const claimed = await store.claimDueRuns(new Date(T0.getTime() + 60_000), 10, 60_000, 50);
      expect(claimed).toHaveLength(10);
      expect(claimed.map((run) => run.id).sort()).toEqual(ids.slice(10).sort());
    });
    // Remove this org's rows so the next test's concurrent claims see only its own due runs.
    await db.execute(
      `delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = '${ORG}')`,
    );
    await db.execute(`delete from workflow_runs where org_id = '${ORG}'`);
    await db.execute(`delete from workflow_documents where org_id = '${ORG}'`);
    await db.execute(`delete from workflows where org_id = '${ORG}'`);
  });

  it("two concurrent claims return disjoint runs and no lease is overwritten", async () => {
    const claimOrg = `${ORG}-parallel`;
    try {
      const owned = await store.createWorkflow({
        orgId: claimOrg,
        name: "claim-concurrent",
        document: {
          name: "claim-concurrent",
          trigger: { event: "order.paid" },
          steps: [{ id: "done", kind: "end", params: {} }],
        },
        createdBy: "e2e",
      });
      const definition = owned.versions[0];
      if (!definition) throw new Error("createWorkflow returned no draft");
      for (let index = 0; index < 40; index += 1) {
        const created = await store.createRun({
          orgId: claimOrg,
          workflowId: owned.id,
          definitionId: definition.id,
          name: "claim-concurrent",
          version: 1,
          driver: "durable",
          currentStep: "done",
          input: {},
        });
        await store.saveRun({
          ...created,
          status: "waiting",
          nextStepAt: new Date(T0.getTime() + index * 1_000),
        });
      }
      const now = new Date(T0.getTime() + 60_000);
      const [first, second] = await Promise.all([
        store.claimDueRuns(now, 20, 60_000, 50),
        store.claimDueRuns(now, 20, 60_000, 50),
      ]);
      const firstIds = new Set(first.map((run) => run.id));
      expect(first).toHaveLength(20);
      expect(second).toHaveLength(20);
      expect(second.every((run) => !firstIds.has(run.id))).toBe(true);
      expect(new Set([...first, ...second].map((run) => run.id)).size).toBe(40);
      // Every claimed row is running with the lease of exactly one claim (the second claim did not
      // overwrite a lease from the first).
      const rows = (await db.execute(`
      select id, status, lease_token from workflow_runs
      where org_id = '${claimOrg}' and name = 'claim-concurrent'
    `)) as unknown as Array<{ id: string; status: string; lease_token: string | null }>;
      const claimTokens = new Set([...first, ...second].map((run) => run.leaseToken));
      expect(rows).toHaveLength(40);
      expect(
        rows.every(
          (row) =>
            row.status === "running" &&
            row.lease_token !== null &&
            claimTokens.has(row.lease_token),
        ),
      ).toBe(true);
    } finally {
      await db.execute(
        `delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = '${claimOrg}')`,
      );
      await db.execute(`delete from workflow_runs where org_id = '${claimOrg}'`);
      await db.execute(`delete from workflow_documents where org_id = '${claimOrg}'`);
      await db.execute(`delete from workflows where org_id = '${claimOrg}'`);
    }
  });
});
