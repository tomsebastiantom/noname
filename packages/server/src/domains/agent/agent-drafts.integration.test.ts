/**
 * Agent drafts and kill switches against a real database (F1/F2).
 *
 * The unit tests prove the service logic against fakes; this proves the SQL the unit tests cannot: the partial
 * unique indexes behind the kill-switch upsert (Postgres treats NULLs as distinct, so the tenant row needs its own
 * arbiter), the apply claim, and the `agent_tasks.kill_switch` mapping.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";
import type { AgentDraftDTO } from "./draft/ports";
import { agentDrafts, agentKillSwitches, agentTasks } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-agent-drafts-${randomUUID()}`;

describe.skipIf(!databaseUrl)("agent drafts and kill switches against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresAgentTaskStorage>;
  const draftId = randomUUID();
  const taskId = randomUUID();

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresAgentTaskStorage(db);
    await db.insert(agentTasks).values({
      id: taskId,
      orgId: ORG,
      type: "orchestrate",
      status: "pending",
      prompt: "draft acceptance",
      input: {},
    });
  });

  afterAll(async () => {
    await db.delete(agentDrafts).where(eq(agentDrafts.orgId, ORG));
    await db.delete(agentKillSwitches).where(eq(agentKillSwitches.orgId, ORG));
    await db.delete(agentTasks).where(eq(agentTasks.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("round-trips a draft, claims it once, and releases the claim", async () => {
    const input: AgentDraftDTO = {
      id: draftId,
      orgId: ORG,
      taskId,
      registeredAgentId: null,
      agentType: "automation",
      kind: "machine",
      status: "draft",
      summary: "Define receipt-flow",
      payload: { name: "receipt-flow", initial: "idle", states: {} },
      baseHash: null,
      appliedRef: null,
      createdBy: {
        actorType: "agent",
        actorId: "agent-1",
        onBehalfOf: "user-1",
        at: new Date(),
      },
      approvedBy: null,
      appliedBy: null,
      rejectedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const created = await storage.createDraft(ORG, input);
    expect(created.id).toBe(draftId);
    expect(created.payload).toEqual(input.payload);
    expect(created.createdBy?.actorType).toBe("agent");

    const listed = await storage.listDrafts(ORG, { taskId });
    expect(listed.map((row) => row.id)).toContain(draftId);

    // The apply claim is one-shot; a second caller gets nothing until it is released.
    expect(await storage.claimDraftApply(ORG, draftId)).not.toBeNull();
    expect(await storage.claimDraftApply(ORG, draftId)).toBeNull();
    await storage.releaseDraftApply(ORG, draftId);
    expect(await storage.claimDraftApply(ORG, draftId)).not.toBeNull();
  });

  it("replaces the tenant switch instead of stacking rows", async () => {
    const first = await storage.upsertKillSwitch(ORG, {
      scope: "tenant",
      enabled: true,
      reason: "incident",
      actorId: "user-1",
    });
    expect(first.scope).toBe("tenant");
    expect(first.agentId).toBeNull();

    const second = await storage.upsertKillSwitch(ORG, {
      scope: "tenant",
      enabled: false,
      actorId: "user-2",
    });
    expect(second.enabled).toBe(false);
    expect(second.updatedBy).toBe("user-2");

    const rows = await storage.listKillSwitches(ORG);
    expect(rows.filter((row) => row.scope === "tenant")).toHaveLength(1);
  });

  it("replaces a per-agent switch and keeps tenants isolated", async () => {
    const agentId = randomUUID();
    await storage.upsertKillSwitch(ORG, {
      scope: "agent",
      agentId,
      enabled: true,
      reason: "bad tool use",
      actorId: "user-1",
    });
    const updated = await storage.upsertKillSwitch(ORG, {
      scope: "agent",
      agentId,
      enabled: true,
      reason: "still investigating",
      actorId: "user-2",
    });
    expect(updated.reason).toBe("still investigating");
    expect(await storage.getKillSwitch(ORG, "agent", agentId)).toMatchObject({ enabled: true });
    // The tenant switch from the previous case is a different row, not overwritten by the agent one.
    expect((await storage.getKillSwitch(ORG, "tenant", null))?.scope).toBe("tenant");
  });

  it("records the kill switch on the run state", async () => {
    await storage.update(ORG, taskId, {
      status: "failed",
      error: "Stopped by the tenant kill switch",
      killSwitch: "tenant",
    });
    const row = await storage.findById(ORG, taskId);
    expect(row?.killSwitch).toBe("tenant");
    expect(row?.status).toBe("failed");
  });
});
