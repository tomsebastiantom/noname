import "dotenv/config";
import { sql } from "drizzle-orm";
import { createDatabase } from "../packages/server/src/drizzle";
import { createWorkflowPostgresStore } from "../packages/server/src/domains/workflows/store";
import { createWorkflowService } from "../packages/server/src/domains/workflows/service";
import type { WorkflowDraft } from "./workflow-smoke-fixtures";
import {
  awaitEventFeature,
  awaitTimeoutFeature,
  childFeature,
  durableFeature,
  foreachFeature,
  linearFeature,
  parentFeature,
  retryFeature,
  transformFeature,
} from "./workflow-smoke-fixtures";

/**
 * Live smoke for WORKFLOW P1 against a real Postgres:
 *
 *   pnpm tsx scripts/workflow-smoke.ts
 *
 * It exercises what the unit tests cannot: the migration's tables, the Postgres adapter's event
 * sequencing and terminal guard, both drivers, the resume sweep, event intake, and **survival across
 * a process boundary** — the connection is closed and reopened between the two sends, so the second
 * send can only happen if the run state is in the database.
 *
 * The notify port is a stub on purpose: the real comms gate is a separate consumer (P3), and a smoke
 * script that sends a real email is not a thing this repo does. The stub counts deliveries so
 * "exactly once" is an assertion, not a claim.
 *
 * It writes to the `workflow-smoke` org and deletes its rows afterwards, so it is safe to re-run.
 */

const ORG = "workflow-smoke";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`smoke failed: ${message}`);
}

interface Connection {
  db: ReturnType<typeof createDatabase>;
  store: ReturnType<typeof createWorkflowPostgresStore>;
  service: ReturnType<typeof createWorkflowService>;
  deliveries: string[];
  /** Attempts against the deliberately flaky trigger, so the retry path is observable. */
  flaky: { attempts: number };
  close: () => Promise<void>;
}

function connect(url: string): Connection {
  const db = createDatabase(url);
  const store = createWorkflowPostgresStore(db);
  const deliveries: string[] = [];
  const flaky = { attempts: 0 };
  const service = createWorkflowService({
    store,
    ports: {
      notify: async (_orgId, input) => {
        // One controlled failure so the retry path is exercised for real, not just in a mock.
        if (input.trigger === "smoke.flaky") {
          flaky.attempts += 1;
          if (flaky.attempts === 1) throw new Error("flaky provider");
        }
        deliveries.push(input.idempotencyKey);
        return { deliveryId: `smoke-delivery-${deliveries.length}` };
      },
      audienceMemberships: async (_orgId, userId) => (userId === "vip-user" ? ["vip"] : []),
    },
  });
  return {
    db,
    store,
    service,
    deliveries,
    flaky,
    close: async () => {
      await (db as unknown as { $client: { end: () => Promise<void> } }).$client.end();
    },
  };
}

async function publish(service: Connection["service"], document: WorkflowDraft) {
  const draft = await service.createDraft(ORG, "smoke", document);
  if (!draft.ok) throw new Error(`createDraft ${document.name}: ${draft.error}`);
  const published = await service.publish(ORG, "smoke", draft.value.id);
  if (!published.ok) throw new Error(`publish ${document.name}: ${published.error}`);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const results: Record<string, unknown> = {};
  let connection = connect(url);
  try {
    // 1. Linear: send -> switch on the delivery fact -> end.
    await publish(connection.service, linearFeature);
    const linear = await connection.service.startRun(ORG, "smoke", {
      name: linearFeature.name,
      input: { to: "smoke@example.com", userId: "vip-user" },
    });
    assert(linear.ok, `startRun linear: ${linear.ok ? "" : linear.error}`);
    assert(linear.value.run.status === "done", `linear status ${linear.value.run.status}`);
    assert(
      (linear.value.run.facts.send as { deliveryId?: string } | undefined)?.deliveryId ===
        "smoke-delivery-1",
      "linear run did not record the send delivery",
    );
    results.linear = {
      runId: linear.value.run.id,
      status: linear.value.run.status,
      events: linear.value.events.map((event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`),
    };

    // 2. Restart survival: start a durable run, close every connection, reconnect, then sweep.
    await publish(connection.service, durableFeature);
    const baseline = connection.deliveries.length;
    const parked = await connection.service.startRun(ORG, "smoke", {
      name: durableFeature.name,
      input: { to: "smoke@example.com" },
    });
    assert(parked.ok, "startRun durable");
    assert(parked.value.run.status === "waiting", `durable status ${parked.value.run.status}`);
    const beforeRestart = connection.deliveries.length - baseline;
    const runId = parked.value.run.id;
    assert(beforeRestart === 1, `expected one send before the restart, got ${beforeRestart}`);

    await connection.close();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    connection = connect(url);

    const swept = await connection.service.resumeDue(50);
    assert(swept.resumed >= 1, `sweep resumed ${swept.resumed}`);
    const afterRestart = connection.deliveries.length;
    assert(afterRestart === 1, `expected exactly one send after the restart, got ${afterRestart}`);

    const finished = await connection.service.getRun(ORG, runId);
    assert(finished?.run.status === "done", `resumed status ${finished?.run.status}`);

    const secondSweep = await connection.service.resumeDue(50);
    assert(secondSweep.resumed === 0, `second sweep resumed ${secondSweep.resumed}`);
    assert(
      connection.deliveries.length === 1,
      `second sweep sent again (${connection.deliveries.length} deliveries)`,
    );

    results.restart = {
      sendsBeforeRestart: beforeRestart,
      sendsAfterRestart: afterRestart,
      statusAfterRestart: finished?.run.status,
      secondSweep,
      idempotencyKeys: connection.deliveries,
      events: finished?.events.map((event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`),
    };

    // 3. Await completed by an event.
    await publish(connection.service, awaitEventFeature);
    const awaiting = await connection.service.startRun(ORG, "smoke", {
      name: awaitEventFeature.name,
    });
    assert(awaiting.ok, "startRun await-event");
    assert(awaiting.value.run.status === "waiting", "await-event did not park");

    const delivered = await connection.service.deliverEvent(ORG, "payment.succeeded", {
      amount: 42,
    });
    assert(delivered.delivered === 1, `event delivered ${delivered.delivered}`);

    const awaitedView = await connection.service.getRun(ORG, awaiting.value.run.id);
    assert(awaitedView?.run.status === "done", `await-event status ${awaitedView?.run.status}`);
    assert(
      (awaitedView?.run.facts.pay as { payload?: { amount?: number } } | undefined)?.payload
        ?.amount === 42,
      "event payload was not recorded as a fact",
    );
    const redelivered = await connection.service.deliverEvent(ORG, "payment.succeeded", {});
    assert(redelivered.delivered === 0, "a completed run accepted a second event");

    results.awaitEvent = {
      delivered,
      redelivered,
      status: awaitedView?.run.status,
      events: awaitedView?.events.map((event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`),
    };

    // 4. Await deadline takes the onTimeout branch.
    await publish(connection.service, awaitTimeoutFeature);
    const timingOut = await connection.service.startRun(ORG, "smoke", {
      name: awaitTimeoutFeature.name,
    });
    assert(timingOut.ok, "startRun await-timeout");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const timeoutSweep = await connection.service.resumeDue(50);
    assert(timeoutSweep.resumed >= 1, `timeout sweep resumed ${timeoutSweep.resumed}`);

    const timedOutView = await connection.service.getRun(ORG, timingOut.value.run.id);
    assert(timedOutView?.run.status === "done", `await-timeout status ${timedOutView?.run.status}`);
    const timedOut = timedOutView?.events.find((event) => event.type === "timed_out");
    assert(timedOut, "no timed_out event was recorded");
    const timeoutFinished = timedOutView?.events.find((event) => event.type === "finished");
    assert(
      timeoutFinished?.payload.reason === "timeout",
      `timeout branch reason ${String(timeoutFinished?.payload.reason)}`,
    );

    results.awaitTimeout = {
      status: timedOutView?.run.status,
      events: timedOutView?.events.map((event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`),
    };

    // 5. Transform: a pure JSONata mapping, then a branch on the mapped fact.
    await publish(connection.service, transformFeature);
    const transformed = await connection.service.startRun(ORG, "smoke", {
      name: transformFeature.name,
      input: { items: [{ price: 32 }, { price: 10 }] },
    });
    assert(transformed.ok, "startRun transform");
    assert(
      transformed.value.run.status === "done",
      `transform status ${transformed.value.run.status}`,
    );
    assert(transformed.value.run.facts.total === 42, "transform did not sum the items");
    results.transform = {
      facts: transformed.value.run.facts,
      events: transformed.value.events.map(
        (event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`,
      ),
    };

    // 6. Retry: the stub fails the first call; the step's second attempt succeeds.
    await publish(connection.service, retryFeature);
    const retried = await connection.service.startRun(ORG, "smoke", {
      name: retryFeature.name,
      input: { to: "smoke@example.com" },
    });
    assert(retried.ok, "startRun retry");
    assert(connection.flaky.attempts === 2, `flaky attempts ${connection.flaky.attempts}`);
    assert(retried.value.run.status === "done", `retry status ${retried.value.run.status}`);
    results.retry = {
      attempts: connection.flaky.attempts,
      status: retried.value.run.status,
      events: retried.value.events.map(
        (event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`,
      ),
    };

    // 7. Foreach: one send per line, each to its own address.
    await publish(connection.service, foreachFeature);
    const beforeLoop = connection.deliveries.length;
    const looped = await connection.service.startRun(ORG, "smoke", {
      name: foreachFeature.name,
      input: { lines: [{ email: "one@example.com" }, { email: "two@example.com" }] },
    });
    assert(looped.ok, "startRun foreach");
    assert(looped.value.run.status === "done", `foreach status ${looped.value.run.status}`);
    const loopSends = connection.deliveries.length - beforeLoop;
    assert(loopSends === 2, `foreach sent ${loopSends} times, expected 2`);
    results.foreach = {
      sends: loopSends,
      facts: looped.value.run.facts,
      events: looped.value.events.map(
        (event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`,
      ),
    };

    // 8. Sub-workflow: the parent calls a published callee as a linked child run.
    await publish(connection.service, childFeature);
    await publish(connection.service, parentFeature);
    const composed = await connection.service.startRun(ORG, "smoke", {
      name: parentFeature.name,
    });
    assert(composed.ok, "startRun parent");
    assert(composed.value.run.status === "done", `parent status ${composed.value.run.status}`);
    const childRef = composed.value.run.facts.child as
      | { runId?: string; status?: string; facts?: Record<string, unknown> }
      | undefined;
    assert(childRef?.status === "done", `child status ${String(childRef?.status)}`);
    assert(childRef?.facts?.mark === "child-ok", "child facts were not recorded on the parent");
    const childRun = childRef?.runId
      ? await connection.store.getRun(ORG, childRef.runId)
      : null;
    assert(childRun?.parentRunId === composed.value.run.id, "child run has no parent link");
    results.subWorkflow = {
      parentStatus: composed.value.run.status,
      child: { runId: childRef?.runId, status: childRef?.status, version: childRun?.version },
      childParentStep: childRun?.parentStepId,
      events: composed.value.events.map(
        (event) => `${event.seq}:${event.type}:${event.stepId ?? "-"}`,
      ),
    };

    // The operator signal: queue depth, what the next sweep would take, and the oldest deadline.
    results.backlog = await connection.service.backlog();

    console.log(JSON.stringify(results, null, 2));
  } finally {
    // Cleanup: the smoke is re-runnable and leaves no rows behind.
    await connection.db.execute(
      sql`delete from workflow_run_events where run_id in (select id from workflow_runs where org_id = ${ORG})`,
    );
    await connection.db.execute(sql`delete from workflow_runs where org_id = ${ORG}`);
    await connection.db.execute(sql`delete from workflow_definitions where org_id = ${ORG}`);
    await connection.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
