import { notificationTemplateRepairRunStatusSchema } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  type NotificationTemplateRepairProcessDeps,
  type NotificationTemplateRepairRun,
  type NotificationTemplateRepairRunStore,
  notificationTemplateRepairProgress,
  notificationTemplateRepairRunStatus,
  processNotificationTemplateRepairRun,
  runNotificationTemplateRepairJob,
  startNotificationTemplateRepairRun,
} from "./notification-template-repair";
import type { NotificationTemplateDefaultsReport } from "./notification-templates";
import type { ProvisioningRecord } from "./ports";

type Tenant = {
  orgId: string;
  slug: string;
  status?: string;
  isPlatform?: boolean;
};

function report(
  overrides: Partial<NotificationTemplateDefaultsReport> = {},
): NotificationTemplateDefaultsReport {
  return {
    contentType: "present",
    welcome: "present",
    missing: [],
    conflicts: [],
    ...overrides,
  };
}

function cloneRun(run: NotificationTemplateRepairRun): NotificationTemplateRepairRun {
  return { ...run };
}

/**
 * In-memory stand-in for the Postgres run store. `startOrGetActive` checks-and-inserts without an
 * intervening await, so a Promise.all of two starts exercises the same one-active-run invariant as
 * the partial unique index; `commitBatch` has the same optimistic cursor guard and atomic result
 * insert as the real transaction.
 */
function memoryRunStore(options: { failCommit?: (attempt: number) => boolean } = {}) {
  const runs = new Map<string, NotificationTemplateRepairRun>();
  const results = new Map<
    string,
    { orgId: string; slug: string; ok: boolean; error: string | null }
  >();
  let nextId = 1;
  let commitAttempts = 0;
  const active = () =>
    [...runs.values()].find((run) => run.state === "queued" || run.state === "running");
  const store: NotificationTemplateRepairRunStore = {
    async startOrGetActive(input) {
      const existing = active();
      if (existing) return { run: cloneRun(existing), created: false };
      const run: NotificationTemplateRepairRun = {
        id: `run-${nextId++}`,
        state: "queued",
        actorId: input.actorId,
        cursor: null,
        processed: 0,
        examined: 0,
        ensured: 0,
        failed: 0,
        noRecord: 0,
        skipped: 0,
        lastError: null,
        createdAt: input.now,
        startedAt: null,
        updatedAt: input.now,
        finishedAt: null,
      };
      runs.set(run.id, run);
      return { run: cloneRun(run), created: true };
    },
    async get(runId) {
      const run = runs.get(runId);
      return run ? cloneRun(run) : null;
    },
    async markRunning(runId, at) {
      const run = runs.get(runId);
      if (!run || (run.state !== "queued" && run.state !== "running")) {
        return run ? cloneRun(run) : null;
      }
      run.state = "running";
      run.startedAt ??= at;
      run.updatedAt = at;
      return cloneRun(run);
    },
    async commitBatch(input) {
      commitAttempts += 1;
      if (options.failCommit?.(commitAttempts)) throw new Error("simulated crash before commit");
      const run = runs.get(input.runId);
      if (run?.state !== "running" || run.cursor !== input.expectedCursor) {
        return { applied: false, run: run ? cloneRun(run) : null };
      }
      run.cursor = input.nextCursor;
      run.processed += input.counts.processed;
      run.examined += input.counts.examined;
      run.ensured += input.counts.ensured;
      run.failed += input.counts.failed;
      run.noRecord += input.counts.noRecord;
      run.skipped += input.counts.skipped;
      run.updatedAt = input.at;
      for (const result of input.results) {
        const key = `${input.runId}:${result.orgId}`;
        if (!results.has(key)) {
          results.set(key, {
            orgId: result.orgId,
            slug: result.slug,
            ok: result.ok,
            error: result.error,
          });
        }
      }
      return { applied: true, run: cloneRun(run) };
    },
    async finish(input) {
      const run = runs.get(input.runId);
      if (!run || (run.state !== "queued" && run.state !== "running")) {
        return null;
      }
      run.state = input.state;
      run.finishedAt = input.at;
      run.updatedAt = input.at;
      return cloneRun(run);
    },
    async fail(input) {
      const run = runs.get(input.runId);
      if (!run || (run.state !== "queued" && run.state !== "running")) {
        return run ? cloneRun(run) : null;
      }
      run.state = "failed";
      run.lastError = input.error;
      run.finishedAt = input.at;
      run.updatedAt = input.at;
      return cloneRun(run);
    },
  };
  return { store, runs, results };
}

function directoryOf(tenants: Tenant[]) {
  const sorted = [...tenants].sort((left, right) => left.slug.localeCompare(right.slug));
  return {
    list: vi.fn(async (filter?: { limit?: number; afterSlug?: string }) => {
      const after = filter?.afterSlug;
      return sorted
        .filter((tenant) => after === undefined || tenant.slug > after)
        .slice(0, filter?.limit ?? 500);
    }),
  };
}

function provisioningStore(records: Set<string>) {
  const steps = new Map<string, Record<string, unknown>>();
  return {
    get: vi.fn(async (orgId: string) =>
      records.has(orgId)
        ? ({
            orgId,
            slug: orgId,
            steps: { ...(steps.get(orgId) ?? {}) },
          } as unknown as ProvisioningRecord)
        : null,
    ),
    mergeStep: vi.fn(async (orgId: string, key: string, step: Record<string, unknown>) => {
      if (!records.has(orgId)) throw new Error("missing record");
      steps.set(orgId, { ...(steps.get(orgId) ?? {}), [key]: step });
      return { orgId } as unknown as ProvisioningRecord;
    }),
  };
}

function depsFor(
  store: NotificationTemplateRepairRunStore,
  tenants: Tenant[],
  options: {
    ensure?: (orgId: string) => Promise<NotificationTemplateDefaultsReport>;
    records?: Set<string>;
    audit?: (input: {
      action: string;
      actorId: string;
      metadata?: Record<string, unknown>;
    }) => Promise<void>;
  } = {},
): NotificationTemplateRepairProcessDeps {
  const records = options.records ?? new Set(tenants.map((tenant) => tenant.orgId));
  return {
    store,
    directory: directoryOf(tenants),
    ensure: options.ensure ?? vi.fn(async () => report()),
    provisioningStore: provisioningStore(records),
    audit: options.audit,
  };
}

describe("durable notification-template repair runs", () => {
  it("walks 501 tenants in 25-tenant keyset batches and persists exact counts", async () => {
    const tenants = Array.from({ length: 501 }, (_, index) => ({
      orgId: `org-${String(index + 1).padStart(4, "0")}`,
      slug: `tenant-${String(index + 1).padStart(4, "0")}`,
      status: "active",
    }));
    const { store, results } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      {
        store,
        enqueue: vi.fn(async () => undefined),
        now: () => new Date("2026-12-26T12:00:00Z"),
      },
      { actorId: "operator-1" },
    );
    const ensure = vi.fn(async () => report());
    const provisions = provisioningStore(new Set(tenants.map((tenant) => tenant.orgId)));
    const audit = vi.fn(
      async (_input: { action: string; actorId: string; metadata?: Record<string, unknown> }) =>
        undefined,
    );
    const progress = vi.fn();
    const deps: NotificationTemplateRepairProcessDeps = {
      store,
      directory: directoryOf(tenants),
      ensure,
      provisioningStore: provisions,
      audit,
      now: () => new Date("2026-12-26T12:01:00Z"),
    };

    const run = await processNotificationTemplateRepairRun(deps, {
      runId: started.runId,
      onProgress: progress,
    });

    expect(run.state).toBe("completed");
    expect(run).toMatchObject({
      processed: 501,
      examined: 501,
      ensured: 501,
      failed: 0,
      noRecord: 0,
      skipped: 0,
    });
    expect(results.size).toBe(501);
    expect(ensure).toHaveBeenCalledTimes(501);
    const list = deps.directory.list as ReturnType<typeof vi.fn>;
    expect(list).toHaveBeenCalledTimes(21);
    expect(list.mock.calls[0]?.[0]).toEqual({ limit: 25 });
    expect(list.mock.calls[1]?.[0]).toEqual({ limit: 25, afterSlug: "tenant-0025" });
    expect(list.mock.calls[20]?.[0]).toEqual({ limit: 25, afterSlug: "tenant-0500" });
    expect(progress).toHaveBeenCalledTimes(22);
    expect(progress.mock.calls.at(-1)?.[0]).toMatchObject({
      state: "completed",
      examined: 501,
      ensured: 501,
    });

    // Bounded audit: counts and run id only — never the per-tenant rows.
    expect(audit).toHaveBeenCalledTimes(1);
    const auditInput = audit.mock.calls[0]?.[0];
    expect(auditInput).toBeDefined();
    expect(auditInput).toMatchObject({
      action: "platform.tenants.notification_templates_repair_completed",
      actorId: "operator-1",
      metadata: {
        runId: started.runId,
        state: "completed",
        processed: 501,
        examined: 501,
        ensured: 501,
        failed: 0,
        noRecord: 0,
        skipped: 0,
      },
    });
    expect(Object.keys(auditInput?.metadata ?? {}).sort()).toEqual([
      "ensured",
      "examined",
      "failed",
      "noRecord",
      "processed",
      "runId",
      "skipped",
      "state",
    ]);
    expect(JSON.stringify(auditInput?.metadata ?? {})).not.toContain("tenant-");
  });

  it("resumes after a crash between committed batches from the persisted cursor without redoing completed tenants", async () => {
    const tenants = Array.from({ length: 60 }, (_, index) => ({
      orgId: `org-${String(index + 1).padStart(3, "0")}`,
      slug: `tenant-${String(index + 1).padStart(3, "0")}`,
      status: "active",
    }));
    const { store } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const ensure = vi.fn(async () => report());
    const deps = depsFor(store, tenants, { ensure });
    const list = deps.directory.list as ReturnType<typeof vi.fn>;
    const realList = list.getMockImplementation();
    let calls = 0;
    list.mockImplementation(async (filter) => {
      calls += 1;
      if (calls === 2) throw new Error("worker process died");
      return realList?.(filter);
    });

    await expect(
      processNotificationTemplateRepairRun(deps, { runId: started.runId }),
    ).rejects.toThrow("worker process died");
    expect((await store.get(started.runId))?.cursor).toBe("tenant-025");
    expect(ensure).toHaveBeenCalledTimes(25);

    // A fresh process (fresh deps, same durable run) resumes at tenant-026.
    const resumedDeps = depsFor(store, tenants, {
      ensure: vi.fn(async () => report()),
    });
    const run = await processNotificationTemplateRepairRun(resumedDeps, {
      runId: started.runId,
    });
    expect(run).toMatchObject({
      state: "completed",
      processed: 60,
      examined: 60,
      ensured: 60,
    });
    expect((await store.get(started.runId))?.cursor).toBe("tenant-060");
    const secondEnsure = resumedDeps.ensure as ReturnType<typeof vi.fn>;
    expect(secondEnsure).toHaveBeenCalledTimes(35);
    expect((secondEnsure.mock.calls as Array<[string]>).map(([orgId]) => orgId)).not.toContain(
      "org-001",
    );
  });

  it("finishes the run before auditing and never turns an audit failure into a failed run or duplicate audit", async () => {
    const tenants = [{ orgId: "org-1", slug: "tenant-1", status: "active" }];
    const { store } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const order: string[] = [];
    const wrapped: NotificationTemplateRepairRunStore = {
      ...store,
      async finish(input) {
        order.push("finish");
        return store.finish(input);
      },
    };
    const audit = vi.fn(async () => {
      order.push("audit");
      throw new Error("audit sink unavailable");
    });
    const deps = depsFor(wrapped, tenants, { audit });

    const run = await processNotificationTemplateRepairRun(deps, { runId: started.runId });

    expect(order).toEqual(["finish", "audit"]);
    expect(run.state).toBe("completed");
    expect(await store.get(started.runId)).toMatchObject({
      state: "completed",
      lastError: null,
    });
    expect(audit).toHaveBeenCalledTimes(1);

    // A retried job sees the terminal row and returns without auditing again.
    const retried = await processNotificationTemplateRepairRun(deps, {
      runId: started.runId,
    });
    expect(retried.state).toBe("completed");
    expect(order).toEqual(["finish", "audit"]);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("audits before the final progress update so a progress-sink throw cannot omit the completion audit", async () => {
    const tenants = [{ orgId: "org-1", slug: "tenant-1", status: "active" }];
    const { store } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const order: string[] = [];
    const wrapped: NotificationTemplateRepairRunStore = {
      ...store,
      async finish(input) {
        order.push("finish");
        return store.finish(input);
      },
    };
    const audit = vi.fn(async () => {
      order.push("audit");
    });
    const deps = depsFor(wrapped, tenants, { audit });
    const onProgress = vi.fn(async (progress: { state: string }) => {
      order.push(`progress:${progress.state}`);
      if (progress.state === "completed") throw new Error("progress sink down");
    });

    await expect(
      processNotificationTemplateRepairRun(deps, { runId: started.runId, onProgress }),
    ).rejects.toThrow("progress sink down");

    expect(order).toEqual(["progress:running", "finish", "audit", "progress:completed"]);
    expect(audit).toHaveBeenCalledTimes(1);

    // The retry sees the terminal row and returns; the already-written audit is not repeated.
    const retried = await processNotificationTemplateRepairRun(deps, {
      runId: started.runId,
    });
    expect(retried.state).toBe("completed");
    expect(order).toEqual(["progress:running", "finish", "audit", "progress:completed"]);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("does not audit when another finisher already consumed the terminal transition", async () => {
    const tenants = [{ orgId: "org-1", slug: "tenant-1", status: "active" }];
    const { store } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const audit = vi.fn(async () => undefined);
    const racing: NotificationTemplateRepairRunStore = {
      ...store,
      async finish(input) {
        // Another finisher wins the transition between our read and our finish call.
        await store.finish(input);
        return null;
      },
    };
    const deps = depsFor(racing, tenants, { audit });

    const run = await processNotificationTemplateRepairRun(deps, { runId: started.runId });

    expect(run.state).toBe("completed");
    expect(audit).not.toHaveBeenCalled();
    expect(
      await store.finish({
        runId: started.runId,
        state: "completed",
        at: new Date("2026-12-26T12:03:00.000Z"),
      }),
    ).toBeNull();
  });

  it("retries a batch that crashed before its commit without double-counting", async () => {
    const tenants = Array.from({ length: 30 }, (_, index) => ({
      orgId: `org-${index + 1}`,
      slug: `tenant-${String(index + 1).padStart(2, "0")}`,
      status: "active",
    }));
    const { store, results } = memoryRunStore({ failCommit: (attempt) => attempt === 1 });
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const ensure = vi.fn(async () => report());
    const deps = depsFor(store, tenants, { ensure });

    await expect(
      processNotificationTemplateRepairRun(deps, { runId: started.runId }),
    ).rejects.toThrow("simulated crash before commit");
    expect((await store.get(started.runId))?.cursor).toBeNull();
    expect(results.size).toBe(0);

    const run = await processNotificationTemplateRepairRun(deps, { runId: started.runId });
    expect(run).toMatchObject({
      state: "completed",
      processed: 30,
      examined: 30,
      ensured: 30,
    });
    // The uncommitted first batch was reprocessed by the idempotent ensurer, but counted once.
    expect(ensure).toHaveBeenCalledTimes(55);
    expect(results.size).toBe(30);
  });

  it("records one tenant's failure and keeps the rest of the batch and run moving", async () => {
    const tenants = [
      { orgId: "org-1", slug: "a", status: "active" },
      { orgId: "org-2", slug: "b", status: "active" },
      { orgId: "org-3", slug: "c", status: "active" },
    ];
    const { store, results } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const ensure = vi.fn(async (orgId: string) => {
      if (orgId === "org-2") throw new Error("content store unavailable");
      return report();
    });
    const deps = depsFor(store, tenants, { ensure });

    const run = await processNotificationTemplateRepairRun(deps, { runId: started.runId });

    expect(run).toMatchObject({
      state: "completed_with_failures",
      processed: 3,
      examined: 3,
      ensured: 2,
      failed: 1,
    });
    expect(ensure).toHaveBeenCalledTimes(3);
    expect(results.get(`${started.runId}:org-2`)).toMatchObject({
      slug: "b",
      ok: false,
      error: "content store unavailable",
    });
    expect((await deps.provisioningStore.get("org-2"))?.steps.notification_templates).toMatchObject(
      {
        status: "failed",
        error: "content store unavailable",
      },
    );
  });

  it("keeps a run active (failed only on the final attempt) so BullMQ retries resume it", async () => {
    const tenants = [{ orgId: "org-1", slug: "tenant-1", status: "active" }];
    const { store } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined) },
      { actorId: "operator-1" },
    );
    const failing = depsFor(store, tenants);
    (failing.directory.list as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("directory unavailable"),
    );

    await expect(
      runNotificationTemplateRepairJob(failing, {
        runId: started.runId,
        isFinalAttempt: false,
      }),
    ).rejects.toThrow("directory unavailable");
    expect((await store.get(started.runId))?.state).toBe("running");

    await expect(
      runNotificationTemplateRepairJob(failing, {
        runId: started.runId,
        isFinalAttempt: true,
      }),
    ).rejects.toThrow("directory unavailable");
    expect(await store.get(started.runId)).toMatchObject({
      state: "failed",
      lastError: "directory unavailable",
    });
  });

  it("returns the active run on a concurrent start and allows a fresh idempotent rerun after completion", async () => {
    const tenants = [
      { orgId: "org-1", slug: "tenant-1", status: "active" },
      { orgId: "org-2", slug: "tenant-2", status: "active" },
    ];
    const { store, runs } = memoryRunStore();
    const enqueue = vi.fn(async () => undefined);
    const started = await Promise.all([
      startNotificationTemplateRepairRun(
        { store, enqueue, now: () => new Date("2026-12-26T12:00:00Z") },
        { actorId: "operator-1" },
      ),
      startNotificationTemplateRepairRun(
        { store, enqueue, now: () => new Date("2026-12-26T12:00:00Z") },
        { actorId: "operator-2" },
      ),
    ]);
    expect(started[0].runId).toBe(started[1].runId);
    expect(started.map((entry) => entry.created).sort()).toEqual([false, true]);
    expect(runs.size).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(2);

    const ensure = vi.fn(async () => report());
    const deps = depsFor(store, tenants, { ensure });
    const first = await processNotificationTemplateRepairRun(deps, {
      runId: started[0].runId,
    });
    expect(first.state).toBe("completed");

    const rerun = await startNotificationTemplateRepairRun(
      { store, enqueue, now: () => new Date("2026-12-26T12:02:00Z") },
      { actorId: "operator-1" },
    );
    expect(rerun.created).toBe(true);
    expect(rerun.runId).not.toBe(first.id);
    const second = await processNotificationTemplateRepairRun(deps, { runId: rerun.runId });
    expect(second).toMatchObject({
      state: "completed",
      examined: 2,
      ensured: 2,
      cursor: "tenant-2",
    });
    expect(ensure).toHaveBeenCalledTimes(4);
    expect(runs.size).toBe(2);
  });

  it("exposes a contract-valid status with ISO timestamps and progress counts", async () => {
    const { store } = memoryRunStore();
    const started = await startNotificationTemplateRepairRun(
      { store, enqueue: vi.fn(async () => undefined), now: () => new Date("2026-12-26T12:00:00Z") },
      { actorId: "operator-1" },
    );
    const run = await store.get(started.runId);
    expect(run).not.toBeNull();
    const status = notificationTemplateRepairRunStatus(run!);
    expect(status).toMatchObject({
      runId: started.runId,
      state: "queued",
      actorId: "operator-1",
      cursor: null,
      processed: 0,
      examined: 0,
      ensured: 0,
      failed: 0,
      noRecord: 0,
      skipped: 0,
    });
    expect(notificationTemplateRepairRunStatusSchema.parse(status)).toEqual(status);
    expect(status.createdAt).toBe("2026-12-26T12:00:00.000Z");
    expect(notificationTemplateRepairProgress(run!)).toMatchObject({
      state: "queued",
      processed: 0,
    });
  });
});
