import { describe, expect, it, vi } from "vitest";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowService } from "./service";

const T0 = new Date("2026-11-26T12:00:00.000Z");

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

const linear = {
  name: "linear",
  trigger: { event: "order.paid" },
  steps: [
    { id: "send", send: { trigger: "review.request" } },
    { id: "done", end: {} },
  ],
};

const waiting = {
  name: "waiting",
  trigger: { event: "order.paid" },
  steps: [
    { id: "pause", wait: { hours: 1 } },
    { id: "done", end: {} },
  ],
};

function setup(now: () => Date = () => T0) {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: ports(), now });
  return { store, service };
}

async function publish(service: ReturnType<typeof setup>["service"], document: unknown) {
  const draft = await service.createDraft("org-1", "admin-1", document);
  if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
  const published = await service.publish("org-1", "admin-1", draft.value.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

describe("workflow service (P1)", () => {
  it("rejects an invalid document at draft time with the validator's issues", async () => {
    const { service } = setup();
    const result = await service.createDraft("org-1", "admin-1", {
      name: "bad",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", sned: { trigger: "review.request" } }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.issues?.[0]?.closest).toBe("send");
  });

  it("versions definitions and runs the latest published one", async () => {
    const { service } = setup();
    const first = await publish(service, linear);
    expect(first.version).toBe(1);

    // A second draft exists but is not published: the run must pin v1.
    const second = await service.createDraft("org-1", "admin-1", {
      ...linear,
      steps: [...linear.steps, { id: "extra", end: { reason: "v2" } }],
    });
    expect(second.ok).toBe(true);

    const run = await service.startRun("org-1", "admin-1", {
      name: "linear",
      input: { to: "buyer@example.com" },
    });

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.value.run.version).toBe(1);
    expect(run.value.run.status).toBe("done");
    expect(
      run.value.events.some((event) => event.type === "step_completed" && event.stepId === "send"),
    ).toBe(true);
  });

  it("rejects an inline run that would park, before creating a run", async () => {
    const { service } = setup();
    await publish(service, waiting);

    const result = await service.startRun("org-1", "admin-1", {
      name: "waiting",
      driver: "inline",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.issues?.[0]?.code).toBe("inline_driver_cannot_block");
  });

  it("refuses to start a workflow that is not published", async () => {
    const { service } = setup();
    await service.createDraft("org-1", "admin-1", linear);

    const result = await service.startRun("org-1", "admin-1", { name: "linear" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
  });

  it("resumes only a waiting run, and only when due", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({ store, ports: ports(), now: () => now });
    await publish(service, waiting);

    const started = await service.startRun("org-1", "admin-1", { name: "waiting" });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.run.status).toBe("waiting");
    const runId = started.value.run.id;

    // Not due yet: the sweep leaves it alone.
    expect(await service.resumeDue()).toEqual({ resumed: 0, failed: 0 });

    // A second resume of a non-waiting run is refused (here: still waiting but not due is a manual
    // resume, which the API allows; the sweep is the deadline-driven path).
    now = new Date(T0.getTime() + 2 * 3_600_000);
    expect(await service.resumeDue()).toEqual({ resumed: 1, failed: 0 });

    const done = await service.getRun("org-1", runId);
    expect(done?.run.status).toBe("done");

    const again = await service.resumeRun("org-1", runId);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.status).toBe(409);
  });

  it("delivers an event to a waiting run exactly once", async () => {
    const { service } = setup();
    const awaiting = {
      name: "await-pay",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pay", await: { event: "payment.succeeded", timeout: { days: 1 } } },
        { id: "done", end: { reason: "paid" } },
      ],
    };
    await publish(service, awaiting);
    const started = await service.startRun("org-1", "admin-1", { name: "await-pay" });
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("waiting");

    const delivered = await service.deliverEvent("org-1", "payment.succeeded", { amount: 42 });
    expect(delivered).toEqual({ delivered: 1, failed: 0 });

    const view = await service.getRun("org-1", started.value.run.id);
    expect(view?.run.status).toBe("done");
    expect(view?.run.facts.pay).toEqual({
      event: "payment.succeeded",
      payload: { amount: 42 },
    });

    // The run is no longer waiting, so a redelivered event has nothing to resolve.
    const again = await service.deliverEvent("org-1", "payment.succeeded", {});
    expect(again.delivered).toBe(0);
  });

  it("cancels a run and refuses further resumption", async () => {
    const { service } = setup();
    await publish(service, waiting);
    const started = await service.startRun("org-1", "admin-1", { name: "waiting" });
    if (!started.ok) throw new Error(started.error);

    const cancelled = await service.cancelRun("org-1", "admin-1", started.value.run.id);
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.value.run.status).toBe("cancelled");

    const resume = await service.resumeRun("org-1", started.value.run.id);
    expect(resume.ok).toBe(false);
  });
});
