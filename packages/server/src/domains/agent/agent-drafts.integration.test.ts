/**
 * Agent drafts and kill switches against a real database (F1/F2).
 *
 * The unit tests prove the service logic against fakes; this proves the SQL the unit tests cannot: the partial
 * unique indexes behind the kill-switch upsert (Postgres treats NULLs as distinct, so the tenant row needs its own
 * arbiter), the compare-and-swap transition, the owner-scoped apply lease and its stale reclaim, cross-org
 * isolation, the scoped list, and the `agent_tasks.kill_switch` mapping.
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
const OTHER_ORG = `e2e-agent-drafts-other-${randomUUID()}`;

function draftInput(overrides: Partial<AgentDraftDTO> = {}): AgentDraftDTO {
  return {
    id: randomUUID(),
    orgId: ORG,
    taskId: TASK_ID,
    registeredAgentId: AGENT_ID,
    agentType: "automation",
    kind: "aggregate_type",
    status: "draft",
    summary: "Define receipt-flow",
    payload: { name: "receipt-flow", initial: "idle", states: {} },
    baseHash: null,
    appliedRef: null,
    applyClaimedAt: null,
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
    ...overrides,
  };
}

const TASK_ID = randomUUID();
const AGENT_ID = randomUUID();

describe.skipIf(!databaseUrl)("agent drafts and kill switches against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresAgentTaskStorage>;

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresAgentTaskStorage(db);
    await db.insert(agentTasks).values({
      id: TASK_ID,
      orgId: ORG,
      type: "orchestrate",
      status: "pending",
      prompt: "draft acceptance",
      input: {},
    });
  });

  afterAll(async () => {
    await db.delete(agentDrafts).where(eq(agentDrafts.orgId, ORG));
    await db.delete(agentDrafts).where(eq(agentDrafts.orgId, OTHER_ORG));
    await db.delete(agentKillSwitches).where(eq(agentKillSwitches.orgId, ORG));
    await db.delete(agentTasks).where(eq(agentTasks.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("round-trips a draft, scopes the list, and isolates another org", async () => {
    const input = draftInput();
    const created = await storage.createDraft(ORG, input);
    expect(created.id).toBe(input.id);
    expect(created.payload).toEqual(input.payload);
    expect(created.createdBy?.actorType).toBe("agent");
    expect(created.applyClaimedAt).toBeNull();

    expect(
      (
        await storage.listDrafts(ORG, { taskId: TASK_ID }, { limit: 50, position: null })
      ).map((row) => row.id),
    ).toContain(input.id);
    // The scoped list: an agent id filter that matches nothing returns nothing, not the org's drafts.
    expect(
      await storage.listDrafts(
        ORG,
        { registeredAgentIds: [] },
        { limit: 50, position: null },
      ),
    ).toEqual([]);
    expect(
      await storage.listDrafts(
        ORG,
        { registeredAgentIds: [randomUUID()] },
        { limit: 50, position: null },
      ),
    ).toEqual([]);
    // Another tenant cannot see it, even with the id.
    expect(await storage.findDraftById(OTHER_ORG, input.id)).toBeNull();
    expect(await storage.listDrafts(OTHER_ORG, undefined, { limit: 50, position: null })).toEqual(
      [],
    );
  });

  it("compare-and-swaps a transition and returns null when it loses", async () => {
    const input = draftInput();
    await storage.createDraft(ORG, input);

    const approved = await storage.updateDraft(
      ORG,
      input.id,
      {
        status: "approved",
        approvedBy: { actorType: "human", actorId: "user-1", onBehalfOf: null, at: new Date() },
      },
      { statuses: ["draft"] },
    );
    expect(approved?.status).toBe("approved");

    // A second approve from the same expected status loses; the row stays approved.
    expect(
      await storage.updateDraft(ORG, input.id, { status: "approved" }, { statuses: ["draft"] }),
    ).toBeNull();
    expect((await storage.findDraftById(ORG, input.id))?.status).toBe("approved");
  });

  it("leases the apply exactly once, and a live lease cannot be stolen", async () => {
    const input = draftInput({ status: "approved" });
    await storage.createDraft(ORG, input);

    const first = await storage.claimDraftApply(ORG, input.id, "claim-1", null);
    expect(first?.applyClaimedAt).toBeTruthy();
    expect(await storage.claimDraftApply(ORG, input.id, "claim-2", null)).toBeNull();
    // A forced reclaim only matches a claim older than the window; this one is live.
    expect(
      await storage.claimDraftApply(ORG, input.id, "claim-2", new Date(Date.now() - 60_000)),
    ).toBeNull();

    // The owner completes; another claim id cannot complete it.
    expect(
      await storage.completeDraftApply(ORG, input.id, "claim-2", {
        appliedRef: "nope",
        appliedBy: { actorType: "human", actorId: "user-1", onBehalfOf: null, at: new Date() },
      }),
    ).toBeNull();
    const completed = await storage.completeDraftApply(ORG, input.id, "claim-1", {
      appliedRef: "receipt-flow",
      appliedBy: { actorType: "human", actorId: "user-1", onBehalfOf: null, at: new Date() },
    });
    expect(completed?.status).toBe("applied");
    expect(completed?.appliedRef).toBe("receipt-flow");
    expect(completed?.applyClaimedAt).toBeNull();

    // An abandoned lease (older than the window) is reclaimable, which is the only path `force` uses.
    const second = draftInput({ status: "approved" });
    await storage.createDraft(ORG, second);
    expect(await storage.claimDraftApply(ORG, second.id, "crashed", null)).toBeTruthy();
    // Simulate the crash: the claim is minutes old, not just taken.
    await db
      .update(agentDrafts)
      .set({ applyClaimedAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(agentDrafts.id, second.id));
    expect(await storage.claimDraftApply(ORG, second.id, "fresh", null)).toBeNull();
    expect(
      await storage.claimDraftApply(ORG, second.id, "fresh", new Date(Date.now() - 60_000)),
    ).not.toBeNull();
  });

  it("rejects the run's open drafts in one statement, never the applied ones", async () => {
    const open = draftInput({ status: "draft" });
    const applied = draftInput({ status: "applied", appliedRef: "kept" });
    await storage.createDraft(ORG, open);
    await storage.createDraft(ORG, applied);

    const count = await storage.rejectOpenDraftsForTask(ORG, TASK_ID, {
      actorType: "human",
      actorId: "user-1",
      onBehalfOf: null,
      at: new Date(),
    });
    expect(count).toBeGreaterThanOrEqual(1);
    expect((await storage.findDraftById(ORG, open.id))?.status).toBe("rejected");
    expect((await storage.findDraftById(ORG, applied.id))?.status).toBe("applied");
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

    const rows = await storage.listKillSwitches(ORG, { limit: 100, position: null });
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
    // The tenant switch is a different row, not overwritten by the agent one.
    expect((await storage.getKillSwitch(ORG, "tenant", null))?.scope).toBe("tenant");
  });

  it("records the kill switch on the run state", async () => {
    await storage.update(ORG, TASK_ID, {
      status: "failed",
      error: "Stopped by the tenant kill switch",
      killSwitch: "tenant",
    });
    const row = await storage.findById(ORG, TASK_ID);
    expect(row?.killSwitch).toBe("tenant");
    expect(row?.status).toBe("failed");
  });
});
