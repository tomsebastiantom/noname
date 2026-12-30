/**
 * AR-AA1 approval request/item model against a real database (migration 0020).
 *
 * Skipped unless `DATABASE_URL` points at a migrated database. Proves one park → one request with
 * concrete items, item decisions in one transaction, one resume CAS when fully decided,
 * duplicate/late idempotency/409, timeout/cancel expiry, the latest-resolved decision read and
 * the review-request queue storage.
 */
import { randomUUID } from "node:crypto";
import { PERMISSIONS } from "@noname/auth";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { DomainError } from "../../kernel/errors/domain-error";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";
import {
  agentApprovalItems,
  agentApprovalRequests,
  agentDrafts,
  agentReviewRequests,
  agentTasks,
  registeredAgents,
} from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-approvals-${randomUUID()}`;

function item(toolCallId: string, tool: string, argsHash: string) {
  return {
    tool,
    toolCallId,
    argsHash,
    args: { sample: true },
    argsPreview: { sample: true },
    effect: "live_write" as const,
  };
}

const TRANSCRIPT = [
  {
    role: "assistant" as const,
    content: [
      {
        type: "tool_call" as const,
        toolCallId: "call_a",
        toolName: "patchLayoutDraft",
        args: { sample: true },
      },
    ],
  },
];

describe.skipIf(!databaseUrl)("AR-AA1 approval request/item model against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresAgentTaskStorage>;

  async function insertRunningTask(): Promise<string> {
    const taskId = randomUUID();
    await db.insert(agentTasks).values({
      id: taskId,
      orgId: ORG,
      type: "orchestrate",
      status: "running",
      prompt: "guarded effect acceptance",
      input: {
        allowedTools: ["patchLayoutDraft", "updateDraftField"],
        actorGrant: {
          permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE, PERMISSIONS.CONTENT_DRAFT_WRITE],
        },
      },
    });
    return taskId;
  }

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresAgentTaskStorage(db);
  });

  afterAll(async () => {
    await db.delete(agentApprovalItems).where(eq(agentApprovalItems.orgId, ORG));
    await db.delete(agentApprovalRequests).where(eq(agentApprovalRequests.orgId, ORG));
    await db.delete(agentDrafts).where(eq(agentDrafts.orgId, ORG));
    await db.delete(agentReviewRequests).where(eq(agentReviewRequests.orgId, ORG));
    await db.delete(registeredAgents).where(eq(registeredAgents.orgId, ORG));
    await db.delete(agentTasks).where(eq(agentTasks.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("parks one request with two concrete items and refuses a second park", async () => {
    const taskId = await insertRunningTask();
    const won = await storage.parkForApproval(ORG, taskId, {
      items: [
        item("call_provider_1", "patchLayoutDraft", "sha256:one"),
        item("call_provider_2", "updateDraftField", "sha256:two"),
      ],
      traceContext: {
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        runId: taskId,
        rootRunId: taskId,
      },
      createdBy: "user-starter",
    });
    expect(won).toBe(true);
    const requests = await storage.listApprovalRequests(ORG, taskId);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request).toMatchObject({
      taskId,
      status: "pending",
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      createdBy: "user-starter",
    });
    expect(request.items).toHaveLength(2);
    expect(request.items.map((entry) => entry.toolCallId)).toEqual([
      "call_provider_1",
      "call_provider_2",
    ]);
    expect(request.items[0]).toMatchObject({
      tool: "patchLayoutDraft",
      argsHash: "sha256:one",
      args: { sample: true },
      effect: "live_write",
      decision: "pending",
    });
    const second = await storage.parkForApproval(ORG, taskId, {
      items: [item("call_provider_3", "patchLayoutDraft", "sha256:three")],
    });
    expect(second).toBe(false);
    expect(await storage.listApprovalRequests(ORG, taskId)).toHaveLength(1);
  });

  it("decides in one transaction, resumes once, and treats duplicates/late decisions idempotently", async () => {
    const taskId = await insertRunningTask();
    await storage.parkForApproval(ORG, taskId, {
      items: [
        item("call_a", "patchLayoutDraft", "sha256:a"),
        item("call_b", "updateDraftField", "sha256:b"),
      ],
      transcript: TRANSCRIPT,
      toolCallsUsed: 3,
    });
    const request = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    const [first, second] = request.items;

    // Partial decision: request stays partially decided, no resume.
    const partial = await storage.decideApprovalRequest({
      orgId: ORG,
      taskId,
      requestId: request.id,
      decisions: [{ itemId: first!.id, decision: "approved" }],
      actorId: "user-reviewer",
    });
    expect(partial.request.status).toBe("partially_decided");
    expect(partial.resumed).toBe(false);
    expect(partial.decidedItemIds).toEqual([first!.id]);
    expect((await storage.findById(ORG, taskId))?.status).toBe("awaiting_approval");
    expect(await storage.claimApprovalResume(ORG, taskId)).toBeNull();

    // Final decision: request resolved, the ONE task resume CAS wins.
    const complete = await storage.decideApprovalRequest({
      orgId: ORG,
      taskId,
      requestId: request.id,
      decisions: [{ itemId: second!.id, decision: "rejected", reason: "not this field" }],
      actorId: "user-reviewer",
    });
    expect(complete.request.status).toBe("resolved");
    expect(complete.resumed).toBe(true);
    expect(complete.resumedTask?.status).toBe("pending");
    expect(complete.decidedItemIds).toEqual([second!.id]);
    expect((await storage.findById(ORG, taskId))?.status).toBe("pending");

    // Replaying the same decision is idempotent: no new decided items, no second resume.
    const replay = await storage.decideApprovalRequest({
      orgId: ORG,
      taskId,
      requestId: request.id,
      decisions: [{ itemId: second!.id, decision: "rejected" }],
      actorId: "user-reviewer",
    });
    expect(replay.idempotent).toBe(true);
    expect(replay.resumed).toBe(false);
    expect(replay.decidedItemIds).toEqual([]);
    // The task is still pending from the lost-enqueue window: the replay hands it back so the
    // route can enqueue it idempotently (no second decision/resume/spans).
    expect(replay.resumedTask?.status).toBe("pending");

    // A conflicting late decision is a 409, never an overwrite.
    await expect(
      storage.decideApprovalRequest({
        orgId: ORG,
        taskId,
        requestId: request.id,
        decisions: [{ itemId: first!.id, decision: "rejected" }],
        actorId: "user-reviewer",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { code: "AGENT_APPROVAL_REQUEST_RESOLVED" },
    });

    // The owning execution claims the durable resume state once: persisted args + transcript.
    const claim = await storage.claimApprovalResume(ORG, taskId);
    expect(claim?.requestId).toBe(request.id);
    expect(claim?.transcript).toEqual(TRANSCRIPT);
    expect(claim?.toolCallsUsed).toBe(3);
    expect(claim?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: "patchLayoutDraft",
          argsHash: "sha256:a",
          args: { sample: true },
          decision: "approved",
        }),
        expect.objectContaining({
          tool: "updateDraftField",
          argsHash: "sha256:b",
          args: { sample: true },
          decision: "rejected",
        }),
      ]),
    );
    // A stale reclaim/retry cannot claim it again: the approved effect is never reused.
    expect(await storage.claimApprovalResume(ORG, taskId)).toBeNull();
  });

  it("expires open requests on timeout/cancel and never revives the task", async () => {
    const taskId = await insertRunningTask();
    await storage.parkForApproval(ORG, taskId, {
      items: [item("call_c", "patchLayoutDraft", "sha256:c")],
    });
    const cancelled = await storage.cancelActive(ORG, taskId, "approval_timeout: no reviewer", {
      status: "failed",
      code: "approval_timeout",
      reason: "approval_timeout: no reviewer",
      finishedAt: new Date().toISOString(),
    });
    expect(cancelled?.status).toBe("failed");
    const request = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    expect(request.status).toBe("expired");
    expect(request.items[0]?.decision).toBe("expired");
    // A cancelled task is terminal; a late decision cannot revive it.
    expect((await storage.findById(ORG, taskId))?.status).toBe("failed");
    await expect(
      storage.decideApprovalRequest({
        orgId: ORG,
        taskId,
        requestId: request.id,
        decisions: [{ itemId: request.items[0]!.id, decision: "approved" }],
        actorId: "user-reviewer",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { code: "AGENT_APPROVAL_REQUEST_EXPIRED" },
    });
  });

  it("cancels (not expires) open requests for a plain cancel and stores review requests", async () => {
    const taskId = await insertRunningTask();
    await storage.parkForApproval(ORG, taskId, {
      items: [item("call_d", "patchLayoutDraft", "sha256:d")],
    });
    await storage.cancelActive(ORG, taskId, "cancelled: parent stopped");
    const request = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    expect(request.status).toBe("cancelled");
    expect(request.items[0]?.decision).toBe("expired");

    const created = await storage.createReviewRequest(ORG, {
      runId: taskId,
      draftIds: ["draft-1", "draft-2"],
      requestedBy: "user-starter",
      note: "please review",
    });
    expect(created).toMatchObject({ status: "open", runId: taskId, requestedBy: "user-starter" });
    expect(await storage.findOpenReviewRequest(ORG, taskId)).toMatchObject({
      id: created.id,
      draftIds: ["draft-1", "draft-2"],
    });
    const open = await storage.listReviewQueueCandidates(ORG, { limit: 200, position: null });
    expect(open.map((entry) => entry.request.id)).toContain(created.id);
    expect(await storage.resolveReviewRequestsForRun(ORG, taskId)).toBe(1);
    expect(await storage.findOpenReviewRequest(ORG, taskId)).toBeNull();
  });

  it("records invalid item transitions as conflicts without mutating the request", async () => {
    const taskId = await insertRunningTask();
    await storage.parkForApproval(ORG, taskId, {
      items: [item("call_e", "patchLayoutDraft", "sha256:e")],
    });
    const request = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    await expect(
      storage.decideApprovalRequest({
        orgId: ORG,
        taskId,
        requestId: request.id,
        decisions: [{ itemId: "00000000-0000-4000-8000-000000000000", decision: "approved" }],
        actorId: "user-reviewer",
      }),
    ).rejects.toBeInstanceOf(DomainError);
    const unchanged = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    expect(unchanged.status).toBe("pending");
    expect(unchanged.items[0]?.decision).toBe("pending");
  });

  it("expires a due request on decide and persists the expired state", async () => {
    const taskId = await insertRunningTask();
    await storage.parkForApproval(ORG, taskId, {
      items: [item("call_due", "patchLayoutDraft", "sha256:due")],
      expiresAt: new Date(Date.now() - 1_000),
      transcript: TRANSCRIPT,
    });
    const request = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    await expect(
      storage.decideApprovalRequest({
        orgId: ORG,
        taskId,
        requestId: request.id,
        decisions: [{ itemId: request.items[0]!.id, decision: "approved" }],
        actorId: "user-reviewer",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { code: "AGENT_APPROVAL_REQUEST_EXPIRED" },
    });
    const after = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    expect(after.status).toBe("expired");
    expect(after.items[0]?.decision).toBe("expired");
    const failedTask = await storage.findById(ORG, taskId);
    expect(failedTask?.status).toBe("failed");
    expect(failedTask?.error).toContain("approval_timeout");
    expect((failedTask?.output?.__agentOutcome as { code?: string } | undefined)?.code).toBe(
      "approval_timeout",
    );
    expect(await storage.claimApprovalResume(ORG, taskId)).toBeNull();
  });

  it("claims each resolved request at most once; a second park needs its own decision", async () => {
    const taskId = await insertRunningTask();
    await storage.parkForApproval(ORG, taskId, {
      items: [item("call_first", "patchLayoutDraft", "sha256:first")],
      transcript: TRANSCRIPT,
    });
    const first = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    await storage.decideApprovalRequest({
      orgId: ORG,
      taskId,
      requestId: first.id,
      decisions: [{ itemId: first.items[0]!.id, decision: "approved" }],
      actorId: "user-reviewer",
    });
    const firstClaim = await storage.claimApprovalResume(ORG, taskId);
    expect(firstClaim?.requestId).toBe(first.id);
    expect(await storage.claimApprovalResume(ORG, taskId)).toBeNull();

    // The resumed execution runs the first effect, the model calls a second guarded tool and
    // parks a new request: the old approval is not returned for it.
    await storage.claimPending(ORG, taskId);
    await storage.parkForApproval(ORG, taskId, {
      // Same tool and same args hash, different concrete provider call: the old approval must
      // not authorize it; only the new item's own decision can.
      items: [item("call_second", "patchLayoutDraft", "sha256:first")],
      transcript: TRANSCRIPT,
    });
    const second = (await storage.listApprovalRequests(ORG, taskId))[0]!;
    expect(second.id).not.toBe(first.id);
    expect(await storage.claimApprovalResume(ORG, taskId)).toBeNull();
    await storage.decideApprovalRequest({
      orgId: ORG,
      taskId,
      requestId: second.id,
      decisions: [{ itemId: second.items[0]!.id, decision: "rejected" }],
      actorId: "user-reviewer",
    });
    const secondClaim = await storage.claimApprovalResume(ORG, taskId);
    expect(secondClaim?.requestId).toBe(second.id);
    expect(secondClaim?.items.map((entry) => entry.toolCallId)).toEqual(["call_second"]);
    expect(await storage.claimApprovalResume(ORG, taskId)).toBeNull();
  });

  it("upserts one open review request per run with the new draft set/note", async () => {
    const taskId = await insertRunningTask();
    const first = await storage.createReviewRequest(ORG, {
      runId: taskId,
      draftIds: ["draft-1"],
      requestedBy: "user-starter",
      note: "first",
    });
    const second = await storage.createReviewRequest(ORG, {
      runId: taskId,
      draftIds: ["draft-1", "draft-2"],
      requestedBy: "user-starter",
      note: "second",
    });
    expect(second.id).toBe(first.id);
    expect(second.draftIds).toEqual(["draft-1", "draft-2"]);
    expect(second.note).toBe("second");
    const open = (
      await storage.listReviewQueueCandidates(ORG, { limit: 200, position: null })
    ).filter((entry) => entry.request.runId === taskId);
    expect(open).toHaveLength(1);
  });

  it("projects review-queue candidates with run gate facts and only selected drafts", async () => {
    const taskId = randomUUID();
    const agentId = randomUUID();
    const draftA = randomUUID();
    const draftB = randomUUID();
    const draftOther = randomUUID();
    await db.insert(registeredAgents).values({
      id: agentId,
      orgId: ORG,
      slug: `queue-${randomUUID()}`,
      label: "Queue agent",
      ownerUserId: "user-owner",
      agentType: "site_builder",
      allowedTools: [],
    });
    await db.insert(agentTasks).values({
      id: taskId,
      orgId: ORG,
      type: "orchestrate",
      status: "completed",
      prompt: "queue candidate",
      input: {},
      registeredAgentId: agentId,
      createdActorType: "human",
      createdActorId: "user-starter",
    });
    await db.insert(agentDrafts).values([
      {
        id: draftA,
        orgId: ORG,
        taskId,
        registeredAgentId: agentId,
        agentType: "site_builder",
        kind: "layout",
        status: "approved",
        summary: "layout",
        payload: {},
      },
      {
        id: draftB,
        orgId: ORG,
        taskId,
        registeredAgentId: agentId,
        agentType: "site_builder",
        kind: "content",
        status: "draft",
        summary: "content",
        payload: {},
      },
      {
        id: draftOther,
        orgId: ORG,
        taskId,
        registeredAgentId: agentId,
        agentType: "site_builder",
        kind: "content",
        status: "draft",
        summary: "not selected",
        payload: {},
      },
    ]);
    const created = await storage.createReviewRequest(ORG, {
      runId: taskId,
      draftIds: [draftA, draftB],
      requestedBy: "user-starter",
      note: "queue",
      requestedAt: new Date("2026-12-05T01:02:03.456Z"),
    });
    const candidates = await storage.listReviewQueueCandidates(ORG, {
      limit: 200,
      position: null,
    });
    const row = candidates.find((candidate) => candidate.request.id === created.id);
    expect(row).toBeDefined();
    expect(row?.request.draftIds).toEqual([draftA, draftB]);
    expect(row?.cursorRequestedAt).toBe("2026-12-05T01:02:03.456000");
    expect(row?.run).toMatchObject({
      status: "completed",
      registeredAgentId: agentId,
      createdBy: { actorType: "human", actorId: "user-starter" },
    });
    expect(row?.agentOwnerUserId).toBe("user-owner");
    expect(row?.selectedDrafts).toHaveLength(2);
    expect(row?.selectedDrafts).toEqual(
      expect.arrayContaining([
        { id: draftA, kind: "layout", status: "approved" },
        { id: draftB, kind: "content", status: "draft" },
      ]),
    );
  });

  it("pages equal requested_at review requests by id through the SQL keyset", async () => {
    const requestedAt = new Date("2099-01-01T00:00:00.500Z");
    const created = [];
    for (let index = 0; index < 3; index += 1) {
      created.push(
        await storage.createReviewRequest(ORG, {
          runId: randomUUID(),
          draftIds: [],
          requestedBy: "user-starter",
          requestedAt,
        }),
      );
    }
    const sorted = [...created].sort((left, right) => (left.id < right.id ? 1 : -1));
    const first = await storage.listReviewQueueCandidates(ORG, { limit: 1, position: null });
    expect(first).toHaveLength(2);
    expect(first[0]?.request.id).toBe(sorted[0]!.id);
    const second = await storage.listReviewQueueCandidates(ORG, {
      limit: 1,
      position: [first[0]!.cursorRequestedAt, first[0]!.request.id],
    });
    expect(second[0]?.request.id).toBe(sorted[1]!.id);
    const third = await storage.listReviewQueueCandidates(ORG, {
      limit: 1,
      position: [second[0]!.cursorRequestedAt, second[0]!.request.id],
    });
    expect(third[0]?.request.id).toBe(sorted[2]!.id);
    expect(new Set([first[0]!.request.id, second[0]!.request.id, third[0]!.request.id]).size).toBe(
      3,
    );
  });
});
