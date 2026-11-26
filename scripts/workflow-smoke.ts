import "dotenv/config";
import { sql } from "drizzle-orm";
import { createDatabase } from "../packages/server/src/drizzle";
import { createWorkflowPostgresStore } from "../packages/server/src/domains/workflows/store";
import { createWorkflowService } from "../packages/server/src/domains/workflows/service";
import type { WorkflowDocument } from "../packages/server/src/domains/workflows/document";

/**
 * Live smoke for WORKFLOW P1 against a real Postgres:
 *
 *   pnpm tsx scripts/workflow-smoke.ts
 *
 * It exercises the vertical slice the tests cannot: the migration's tables, the Postgres adapter's
 * event sequencing and terminal-run guard, `advance()` with both drivers, and the resume sweep. The
 * notify port is a stub on purpose — the real comms gate is a separate consumer (P3) and sending a
 * real email from a smoke script is not a thing this repo does.
 *
 * It writes to the `workflow-smoke` org and deletes its rows afterwards, so it is safe to re-run.
 */

const ORG = "workflow-smoke";

const linearFeature: WorkflowDocument = {
  name: "smoke-linear",
  description: "send -> switch on the delivery fact -> end",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "send", send: { trigger: "review.request" } },
    {
      id: "branch",
      switch: [
        { when: { "send.deliveryId": { exists: true } }, goto: "done" },
        { goto: "end" },
      ],
    },
    { id: "done", end: { reason: "delivered" } },
  ],
};

const durableFeature: WorkflowDocument = {
  name: "smoke-durable",
  description: "wait one second, then end — proves park + resume",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "pause", wait: { seconds: 1 } },
    { id: "done", end: { reason: "deadline passed" } },
  ],
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`smoke failed: ${message}`);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = createDatabase(url);
  const store = createWorkflowPostgresStore(db);
  const notifications: string[] = [];
  const service = createWorkflowService({
    store,
    ports: {
      notify: async (_orgId, input) => {
        notifications.push(input.idempotencyKey);
        return { deliveryId: `smoke-delivery-${notifications.length}` };
      },
      audienceMemberships: async (_orgId, userId) => (userId === "vip-user" ? ["vip"] : []),
    },
  });

  const results: Record<string, unknown> = {};
  try {
    // 1. Publish and run the linear workflow.
    const draft = await service.createDraft(ORG, "smoke", linearFeature);
    assert(draft.ok, `createDraft linear: ${draft.ok ? "" : draft.error}`);
    const published = await service.publish(ORG, "smoke", draft.value.id);
    assert(published.ok, `publish linear: ${published.ok ? "" : published.error}`);

    const linear = await service.startRun(ORG, "smoke", {
      name: "smoke-linear",
      input: { to: "smoke@example.com", userId: "vip-user" },
    });
    assert(linear.ok, `startRun linear: ${linear.ok ? "" : linear.error}`);
    assert(linear.value.run.status === "done", `linear run status ${linear.value.run.status}`);
    assert(
      (linear.value.run.facts.send as { deliveryId?: string } | undefined)?.deliveryId ===
        "smoke-delivery-1",
      "linear run did not record the send delivery",
    );
    results.linear = {
      runId: linear.value.run.id,
      status: linear.value.run.status,
      version: linear.value.run.version,
      events: linear.value.events.map((event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`),
    };

    // 2. Publish and park the durable workflow, then resume it through the real deadline.
    const durableDraft = await service.createDraft(ORG, "smoke", durableFeature);
    assert(durableDraft.ok, "createDraft durable");
    const durablePublished = await service.publish(ORG, "smoke", durableDraft.value.id);
    assert(durablePublished.ok, "publish durable");

    const parked = await service.startRun(ORG, "smoke", { name: "smoke-durable" });
    assert(parked.ok, "startRun durable");
    assert(parked.value.run.status === "waiting", `durable run status ${parked.value.run.status}`);
    assert(parked.value.run.nextStepAt !== null, "durable run has no deadline");

    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const swept = await service.resumeDue(50);
    assert(swept.resumed >= 1, `resume sweep resumed ${swept.resumed}`);

    const finished = await service.getRun(ORG, parked.value.run.id);
    assert(finished?.run.status === "done", `resumed run status ${finished?.run.status}`);
    results.durable = {
      runId: parked.value.run.id,
      statusAtPark: parked.value.run.status,
      statusAfterResume: finished?.run.status,
      events: finished?.events.map(
        (event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`,
      ),
    };

    // 3. A second sweep must not re-run the finished workflow (the terminal guard).
    const secondSweep = await service.resumeDue(50);
    assert(secondSweep.resumed === 0, `second sweep resumed ${secondSweep.resumed}`);
    results.secondSweep = secondSweep;
    results.idempotencyKeys = notifications;

    console.log(JSON.stringify(results, null, 2));
  } finally {
    // Cleanup: the smoke is re-runnable and leaves no rows behind.
    await db.execute(
      sql`delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = ${ORG})`,
    );
    await db.execute(sql`delete from workflow_runs where org_id = ${ORG}`);
    await db.execute(sql`delete from workflow_definitions where org_id = ${ORG}`);
    await (db as unknown as { $client: { end: () => Promise<void> } }).$client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
