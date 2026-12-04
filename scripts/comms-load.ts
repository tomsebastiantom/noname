/**
 * Comms load harness (RFC-COMMS-001 §7.2).
 *
 * Measures the pipe we built, not the provider: enqueue latency through admission control,
 * per-tenant fairness with workers running, and gate lookup cost against a real table. The provider
 * is simulated at 200 ms per send — enough to size worker concurrency, and honest about the fact
 * that real sender throughput depends on the provider account, not on this code.
 *
 *   DATABASE_URL=... REDIS_URL=redis://127.0.0.1:6379 pnpm comms:load
 *   ... pnpm comms:load --contacts=200000 --seconds=60 --concurrency=40
 *
 * Exits non-zero when a threshold is missed, so it can gate a release.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { Worker } from "bullmq";
import { createDatabase } from "../packages/server/src/drizzle";
import { createNotificationsStorage } from "../packages/server/src/domains/notifications/adapters/postgres";
import {
  type Admission,
  createAdmission,
} from "../packages/server/src/domains/notifications/admission";
import { redisCounter } from "../packages/server/src/domains/notifications/admission-redis";
import { createCommsGate } from "../packages/server/src/domains/notifications/gate";
import {
  type CommsJobData,
  getCommsQueue,
  queueNameFor,
} from "../packages/server/src/domains/notifications/delivery/queue";
import { commsContacts } from "../packages/server/src/domains/notifications/schema";
import { getRedisConnection } from "../packages/server/src/kernel/runtime/redis";

const PROVIDER_LATENCY_MS = 200;
const ENQUEUE_P99_BUDGET_MS = 50;
const FAIRNESS_P95_BUDGET_MS = 2_000;

function arg(name: string, fallback: number): number {
  const found = process.argv.find((value) => value.startsWith(`--${name}=`));
  const parsed = found ? Number(found.slice(name.length + 3)) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required");

  const seconds = arg("seconds", 20);
  const contactCount = arg("contacts", 20_000);
  const concurrency = arg("concurrency", 40);

  const db = createDatabase(databaseUrl);
  const storage = createNotificationsStorage(db);
  const gate = createCommsGate({ storage });
  const admit: Admission = createAdmission({ counter: redisCounter });

  const orgA = `load-a-${randomUUID()}`;
  const orgB = `load-b-${randomUUID()}`;
  const queue = getCommsQueue("tx");

  const enqueueLatencies: number[] = [];
  const delaysByOrg = new Map<string, number[]>();

  async function enqueue(orgId: string) {
    const deliveryId = randomUUID();
    await storage.insertDelivery({
      id: deliveryId,
      orgId,
      userId: null,
      channel: "email",
      provider: "resend",
      toAddress: `load-${deliveryId.slice(0, 8)}@example.com`,
      subject: "load",
      status: "queued",
      trigger: "load",
      templateId: "load",
      purpose: "transactional",
    });

    const started = performance.now();
    const decision = await admit(orgId, "tx");
    // Mirrors `enqueueSend`: an over-budget tenant gets a *delayed job*, not a sleeping caller.
    // Sleeping here would measure admission backoff and call it enqueue latency.
    const options: { jobId: string; delay?: number } = { jobId: `load_${deliveryId}` };
    if (!decision.ok) options.delay = decision.retryAfterMs;

    await queue.add("send", { deliveryId, orgId } satisfies CommsJobData, options);
    enqueueLatencies.push(performance.now() - started);
  }

  // Tenant A oversubscribes (100/s); tenant B behaves (5/s). Admission must absorb A's excess
  // without letting A's load delay B.
  const aTimer = setInterval(() => {
    for (let i = 0; i < 4; i += 1) void enqueue(orgA);
  }, 40);
  const bTimer = setInterval(() => {
    void enqueue(orgB);
  }, 200);

  const worker = new Worker<CommsJobData>(
    queueNameFor("tx"),
    async (job) => {
      const delay = Date.now() - Number(job.timestamp);
      const list = delaysByOrg.get(job.data.orgId) ?? [];
      list.push(delay);
      delaysByOrg.set(job.data.orgId, list);
      await sleep(PROVIDER_LATENCY_MS); // simulated provider
    },
    { connection: getRedisConnection(), concurrency },
  );

  await sleep(seconds * 1000);
  clearInterval(aTimer);
  clearInterval(bTimer);
  await sleep(1_000); // let in-flight enqueues settle before closing the worker
  await worker.close();
  await queue.obliterate({ force: true });

  // Gate lookup cost against a real contact table.
  const scaleOrg = `load-scale-${randomUUID()}`;
  const batch = 500;
  for (let start = 0; start < contactCount; start += batch) {
    const size = Math.min(batch, contactCount - start);
    await db.insert(commsContacts).values(
      Array.from({ length: size }, () => ({
        id: randomUUID(),
        orgId: scaleOrg,
        userId: randomUUID(),
        email: `person-${randomUUID()}@example.com`,
        source: "load",
      })),
    );
  }

  // A bulk insert leaves the planner without statistics; without this the lookup can fall back to
  // a sequential scan and the harness measures autovacuum's schedule instead of the query.
  await db.execute("analyze comms_contacts");

  const sampleCount = Math.min(2_000, contactCount);
  const gateLatencies: number[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const started = performance.now();
    await gate(scaleOrg, {
      channel: "email",
      purpose: "transactional",
      address: `person-${randomUUID()}@example.com`,
    });
    gateLatencies.push(performance.now() - started);
  }

  const enqueueP99 = percentile(enqueueLatencies, 99);
  const aDelays = delaysByOrg.get(orgA) ?? [];
  const bDelays = delaysByOrg.get(orgB) ?? [];
  const bP95 = percentile(bDelays, 95);
  const scaleP95 = percentile(gateLatencies, 95);

  console.log("");
  console.log(
    `enqueue latency  p50 ${percentile(enqueueLatencies, 50).toFixed(1)}ms  ` +
      `p95 ${percentile(enqueueLatencies, 95).toFixed(1)}ms  p99 ${enqueueP99.toFixed(1)}ms  ` +
      `(budget ${ENQUEUE_P99_BUDGET_MS}ms, n=${enqueueLatencies.length})`,
  );
  console.log(
    `fairness         tenant A p95 ${percentile(aDelays, 95).toFixed(0)}ms  ` +
      `tenant B p95 ${bP95.toFixed(0)}ms  (budget ${FAIRNESS_P95_BUDGET_MS}ms, ` +
      `jobs A=${aDelays.length} B=${bDelays.length})`,
  );
  console.log(
    `gate @ ${contactCount} contacts  p95 ${scaleP95.toFixed(1)}ms  (n=${gateLatencies.length})`,
  );

  const failures: string[] = [];
  if (enqueueP99 > ENQUEUE_P99_BUDGET_MS) failures.push("enqueue p99 over budget");
  if (bP95 > FAIRNESS_P95_BUDGET_MS) failures.push("tenant B p95 delay over budget");
  if (bDelays.length === 0) failures.push("tenant B received no jobs — harness did not run");

  for (const orgId of [orgA, orgB, scaleOrg]) {
    await db.execute(`delete from comms_deliveries where org_id = '${orgId}'`);
    await db.execute(`delete from comms_contacts where org_id = '${orgId}'`);
  }

  if (failures.length > 0) {
    console.error(`FAIL: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("PASS");
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
