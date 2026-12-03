/**
 * The human-approval gate, against a real database (SRV-EX-08).
 *
 * The unit test proves the resolver excludes approval-guarded tools; this proves the loop that makes that exclusion meaningful — a recorded decision is what the executor
 * reads, and a second decision for the same (task, tool) replaces the first rather than stacking grants.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";
import { requiresHumanApproval, resolveActiveTools } from "./mastra/guards";
import { agentApprovals, agentTasks } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-approvals-${randomUUID()}`;

describe.skipIf(!databaseUrl)("agent tool approvals against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresAgentTaskStorage>;
  let taskId: string;

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresAgentTaskStorage(db);
    taskId = randomUUID();
    await db.insert(agentTasks).values({
      id: taskId,
      orgId: ORG,
      type: "orchestrate",
      status: "pending",
      prompt: "approval gate acceptance",
      input: {},
    });
  });

  afterAll(async () => {
    await db.delete(agentApprovals).where(eq(agentApprovals.orgId, ORG));
    await db.delete(agentTasks).where(eq(agentTasks.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("gates the five approval-guarded tools and opens one per recorded decision", async () => {
    // Nothing approved yet: the draft tools are not in the run's toolset.
    expect(await storage.approvedTools(ORG, taskId)).toEqual([]);
    expect(resolveActiveTools(null, { approved: [] })).not.toContain("generateLayoutDraft");

    const approval = await storage.recordToolApproval({
      orgId: ORG,
      taskId,
      tool: "generateLayoutDraft",
      decision: "approved",
      reason: "drafting a hero is fine for this task",
      actorId: "user-1",
    });
    expect(approval.decision).toBe("approved");
    expect(approval.reason).toBe("drafting a hero is fine for this task");

    // The executor reads this list; the approved tool is now available and the others still are not.
    const approved = await storage.approvedTools(ORG, taskId);
    const active = resolveActiveTools(null, { approved });
    expect(active).toContain("generateLayoutDraft");
    for (const tool of ["patchLayoutDraft", "updateDraftField"] as const) {
      expect(requiresHumanApproval(tool)).toBe(true);
      expect(active).not.toContain(tool);
    }
  });

  it("replaces a decision rather than stacking grants", async () => {
    await storage.recordToolApproval({
      orgId: ORG,
      taskId,
      tool: "generateLayoutDraft",
      decision: "rejected",
      reason: "changed my mind",
      actorId: "user-2",
    });

    expect(await storage.approvedTools(ORG, taskId)).toEqual([]);
    const listed = await storage.listToolApprovals(ORG, taskId);
    const forTool = listed.filter((row) => row.tool === "generateLayoutDraft");
    expect(forTool).toHaveLength(1);
    expect(forTool[0]?.decision).toBe("rejected");
    expect(forTool[0]?.actorId).toBe("user-2");
  });
});
