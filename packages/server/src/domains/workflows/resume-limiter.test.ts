import { describe, expect, it, vi } from "vitest";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowService } from "./service";
import { startByName } from "./testing/author";

/**
 * AR-F1: the resume sweep acquires the shared tenant limiter per claimed run and releases it on
 * every exit. A denied run is handed back to `waiting` with bounded backoff, never dropped and
 * never advanced; another tenant's run in the same tick still progresses.
 */
const T0 = new Date("2026-11-26T12:00:00.000Z");
const ACTOR = { kind: "human" as const, id: "admin-1" };

const waiting = {
  name: "waiting",
  trigger: { event: "order.paid" },
  steps: [
    { id: "pause", kind: "wait", params: { hours: 1 } },
    { id: "done", kind: "end", params: {} },
  ],
};

const POLICY = {
  maxConcurrentRuns: 1,
  runsPerMinute: 60,
  burst: 60,
  allowedModels: null,
  allowedProviders: null,
};
const LIMITS = { org: POLICY, scope: POLICY };

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

async function publish(service: ReturnType<typeof createWorkflowService>, orgId: string) {
  const draft = await service.createWorkflow(orgId, ACTOR, waiting);
  if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
  const published = await service.publishWorkflow(orgId, ACTOR, draft.value.id);
  if (!published.ok) throw new Error(published.error);
}

async function parkedRun(
  service: ReturnType<typeof createWorkflowService>,
  orgId: string,
): Promise<string> {
  const started = await startByName(service, orgId, ACTOR, { name: "waiting" });
  if (!started.ok) throw new Error(started.error);
  expect(started.value.run.status).toBe("waiting");
  return started.value.run.id;
}

describe("AR-F1 workflow resume sweep limiter", () => {
  it("denies one tenant without dropping its claim, releases a denial, and still advances the other", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore();
    const release = vi.fn(async () => {});
    const acquire = vi.fn(async (input: { orgId: string }) => {
      if (input.orgId === "org-heavy") {
        return { ok: false as const, reason: "concurrency" as const, retryAfterMs: 30_000 };
      }
      return {
        ok: true as const,
        lease: { id: "lease-light", release, renew: vi.fn(async () => true) },
        limits: LIMITS,
        policy: POLICY,
      };
    });
    const service = createWorkflowService({
      store,
      ports: ports(),
      now: () => now,
      runtime: { acquire } as never,
    });
    await publish(service, "org-heavy");
    await publish(service, "org-light");
    const heavyId = await parkedRun(service, "org-heavy");
    const lightId = await parkedRun(service, "org-light");

    now = new Date(T0.getTime() + 2 * 3_600_000);
    expect(await service.resumeDue()).toEqual({ resumed: 1, failed: 0 });

    // The light tenant advanced and its lease was released exactly once.
    expect((await service.getRun("org-light", lightId))?.run.status).toBe("done");
    expect(release).toHaveBeenCalledTimes(1);
    // The heavy tenant is back in the queue, due after the denied retry-after (bounded).
    const heavy = await service.getRun("org-heavy", heavyId);
    expect(heavy?.run.status).toBe("waiting");
    expect(heavy?.run.nextStepAt?.getTime()).toBe(now.getTime() + 30_000);
    expect(heavy?.run.leaseToken).toBeNull();
    expect(acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-heavy",
        channel: "workflow",
        scope: "workflow_resume",
        ttlMs: 120_000,
      }),
    );
    expect(acquire).toHaveBeenCalledTimes(2);
  });

  it("caps the denied retry delay at five minutes so a bad release cannot strand a run", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({
      store,
      ports: ports(),
      now: () => now,
      runtime: {
        acquire: vi.fn(async () => ({
          ok: false as const,
          reason: "concurrency" as const,
          retryAfterMs: 10 * 60_000,
        })),
      } as never,
    });
    await publish(service, "org-heavy");
    const runId = await parkedRun(service, "org-heavy");
    now = new Date(T0.getTime() + 2 * 3_600_000);
    expect(await service.resumeDue()).toEqual({ resumed: 0, failed: 0 });
    const run = await service.getRun("org-heavy", runId);
    expect(run?.run.nextStepAt?.getTime()).toBe(now.getTime() + 300_000);
  });

  it("releases each acquired lease when the advance fails", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore();
    const release = vi.fn(async () => {});
    const service = createWorkflowService({
      store,
      ports: ports(),
      now: () => now,
      runtime: {
        acquire: vi.fn(async () => ({
          ok: true as const,
          lease: { id: "lease", release, renew: vi.fn(async () => true) },
          limits: LIMITS,
          policy: POLICY,
        })),
      } as never,
    });
    await publish(service, "org-a");
    const runId = await parkedRun(service, "org-a");
    // Make the claimed advance fail by removing the run's definition from the store.
    now = new Date(T0.getTime() + 2 * 3_600_000);
    await store.saveRun({
      ...(await store.getRun("org-a", runId))!,
      status: "waiting",
      nextStepAt: new Date(T0.getTime() + 3_600_000),
    });
    // Corrupt the pinned definition id so the runner throws inside the sweep.
    const before = (await store.getRun("org-a", runId))!;
    await store.saveRun({ ...before, definitionId: "missing-definition" });
    await service.resumeDue();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
