#!/usr/bin/env tsx
/**
 * Prove a dead claim is reclaimed exactly once (SRV-EX-01).
 *
 * The acceptance criterion the row names: kill a claim mid-run and show `reclaimStale` recovers it. This seeds three agent tasks — one abandoned `running` task whose
 * heartbeat is two hours old, one `running` task that is still being worked on, and one `pending` task — then reclaims with a thirty-minute window and prints what moved.
 * Nothing but the abandoned one may move, and a second pass must find nothing (exactly once).
 *
 * Rollback: the script deletes the rows it created.
 */
import { randomUUID } from "node:crypto";
import "dotenv/config";
import { and, eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/drizzle";
import { createPostgresAgentTaskStorage } from "../src/domains/agent/adapters/postgres";
import { agentTasks } from "../src/domains/agent/schema";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const db = createDatabase(url);
const storage = createPostgresAgentTaskStorage(db);
const orgId = process.env.SEED_ORG_ID ?? "398655937176469540";
const stamp = Date.now();

// A previous aborted run may have left rows; clear them so this proof can be re-run.
await db.delete(agentTasks).where(and(eq(agentTasks.orgId, orgId), eq(agentTasks.prompt, "stale-claim proof")));

const insert = async (id: string, status: "pending" | "running", heartbeatAt: Date | null) =>
  db.insert(agentTasks).values({
    id,
    orgId,
    type: "generate_layout",
    status,
    prompt: "stale-claim proof",
    input: {},
    heartbeatAt,
  });

const abandoned = randomUUID();
const alive = randomUUID();
const pending = randomUUID();

const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
await insert(abandoned, "running", twoHoursAgo);
await insert(alive, "running", new Date());
await insert(pending, "pending", null);

const cutoff = new Date(Date.now() - 30 * 60 * 1000);
const reclaimed = await storage.reclaimStale(cutoff);
const again = await storage.reclaimStale(cutoff);

const mine = reclaimed.filter((task) => task.orgId === orgId).map((task) => task.id);
const statusOf = async (id: string) =>
  (await db.select().from(agentTasks).where(eq(agentTasks.id, id)))[0]?.status;

console.log(`reclaimed: ${mine.length} (expected 1 — the abandoned run)`);
console.log(`second pass: ${again.length} (expected 0 — exactly once)`);
console.log(`abandoned → ${await statusOf(abandoned)} · alive → ${await statusOf(alive)} · pending → ${await statusOf(pending)}`);
await storage.heartbeat(orgId, alive);

const ok =
  mine.length === 1 &&
  mine[0] === abandoned &&
  again.length === 0 &&
  (await statusOf(abandoned)) === "pending" &&
  (await statusOf(alive)) === "running" &&
  (await statusOf(pending)) === "pending";
console.log(ok ? "an abandoned claim is reclaimed exactly once, and a live one is left alone" : "reclaim did not behave");

await db.delete(agentTasks).where(and(eq(agentTasks.orgId, orgId), inArray(agentTasks.id, [abandoned, alive, pending])));
await db.$client.end({ timeout: 5 });
if (!ok) process.exitCode = 1;
