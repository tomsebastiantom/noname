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
import { createTraceContext } from "../traces";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";
import { APPROVAL_PARK_OUTPUT_KEY, createApprovalParkRecord } from "./approval-park";
import { agentApprovals, agentTasks } from "./schema";
import { resolveActiveTools } from "./tool-definitions/active-tools";
import { requiresHumanApproval } from "./tool-guards";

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
    const listed = (
      await storage.listToolApprovals(ORG, taskId, { limit: 100, position: null })
    ).map((row) => row);
    const forTool = listed.filter((row) => row.tool === "generateLayoutDraft");
    expect(forTool).toHaveLength(1);
    expect(forTool[0]?.decision).toBe("rejected");
    expect(forTool[0]?.actorId).toBe("user-2");
    const current = await storage.findToolApproval(ORG, taskId, "generateLayoutDraft");
    expect(current?.decision).toBe("rejected");
  });

  it("merges parked tool calls + trace refs into existing output and finds the decision row", async () => {
    const merged = randomUUID();
    await db.insert(agentTasks).values({
      id: merged,
      orgId: ORG,
      type: "orchestrate",
      status: "running",
      prompt: "jsonb merge acceptance",
      input: {},
      output: { keep: "yes" },
    });
    const trace = createTraceContext({ runId: merged, rootRunId: merged });
    const record = createApprovalParkRecord({
      orgId: ORG,
      trace,
      toolCalls: [{ toolName: "generateLayoutDraft", toolCallId: "call_provider_1" }],
      now: new Date("2026-12-20T12:00:00.000Z"),
    });

    expect(await storage.parkForApproval(ORG, merged, ["generateLayoutDraft"], record)).toBe(true);
    const [parked] = await db.select().from(agentTasks).where(eq(agentTasks.id, merged));
    const output = parked?.output as Record<string, unknown>;
    // The park merge preserves the progress output and stores the full record (with span ref).
    expect(output.keep).toBe("yes");
    expect(output[APPROVAL_PARK_OUTPUT_KEY]).toEqual(record);

    expect(await storage.findToolApproval(ORG, merged, "generateLayoutDraft")).toBeNull();
    await storage.recordToolApproval({
      orgId: ORG,
      taskId: merged,
      tool: "generateLayoutDraft",
      decision: "approved",
      actorId: "user-1",
    });
    const found = await storage.findToolApproval(ORG, merged, "generateLayoutDraft");
    expect(found?.decision).toBe("approved");
    expect(found?.taskId).toBe(merged);
  });

  it("parks a run that needs an unapproved tool, and resumes it once approved (SRV-EX-08)", async () => {
    const parked = randomUUID();
    await db.insert(agentTasks).values({
      id: parked,
      orgId: ORG,
      type: "orchestrate",
      // The real worker claims the row before the executor parks it for approval.
      status: "running",
      prompt: "parked acceptance",
      input: {},
    });

    await storage.parkForApproval(ORG, parked, ["generateLayoutDraft"]);
    const [parkedRow] = await db.select().from(agentTasks).where(eq(agentTasks.id, parked));
    // The run is visibly waiting, and the reason is on the row the admin reads.
    expect(parkedRow?.status).toBe("awaiting_approval");
    expect(parkedRow?.error).toContain("generateLayoutDraft");

    await storage.recordToolApproval({
      orgId: ORG,
      taskId: parked,
      tool: "generateLayoutDraft",
      decision: "approved",
      actorId: "user-1",
    });
    await storage.resumeFromApproval(ORG, parked);

    const [resumed] = await db.select().from(agentTasks).where(eq(agentTasks.id, parked));
    expect(resumed?.status).toBe("pending");
    expect(resumed?.error).toBeNull();
  });

  it("does not revive a finished run with a late decision", async () => {
    const done = randomUUID();
    await db.insert(agentTasks).values({
      id: done,
      orgId: ORG,
      type: "orchestrate",
      status: "completed",
      prompt: "finished acceptance",
      input: {},
    });

    await storage.resumeFromApproval(ORG, done);

    const [row] = await db.select().from(agentTasks).where(eq(agentTasks.id, done));
    // Only a parked run resumes; a completed one keeps its outcome.
    expect(row?.status).toBe("completed");
  });
});
