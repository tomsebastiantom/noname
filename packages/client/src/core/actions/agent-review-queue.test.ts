import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTask } from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import { agentReviewActions, resetAgentReviewPagersForTests } from "./agent-review";

/**
 * DEF-WALKH-3 — the parked-run queue must not vanish while the run is being resumed.
 *
 * `PUT /tasks/:id/tool-approvals` records the decision, resumes + enqueues the run whenever no rejected tool blocks it,
 * and the executor then runs to the next guarded tool and parks again. For the first of two approvals the server is
 * therefore not in `awaiting_approval` for ~200 ms (walk-h measured 185 ms between the decision row and the re-park).
 * The action used to re-read the queue once, immediately, and render "No run is waiting for a tool decision." while the
 * second tool was still waiting. The fix reads the decided task until it is parked again or terminal, then re-reads the
 * queue. These wire tests pin both ends: a two-step approval keeps the row, and a completed run still leaves the queue.
 */

const TASK_ID = "eb06caf8-686a-4c00-8b6e-254df6868b01";
const TASK_PATH = `/api/agents/tasks/${TASK_ID}`;
const DECISION_PATH = `/api/agents/tasks/${TASK_ID}/tool-approvals`;
const QUEUE_PATH = "/api/agents/tasks?status=awaiting_approval";

type Status = AgentTask["status"];

function task(status: Status, error: string | null = null): AgentTask {
  return {
    id: TASK_ID,
    orgId: "org-1",
    type: "orchestrate",
    status,
    prompt: "WALK-H-PARKED a spring promo landing page",
    input: {},
    output: null,
    error,
    model: null,
    tokens: null,
    heartbeatAt: null,
    usageBudgetState: null,
    killSwitch: null,
    registeredAgentId: "agent-1",
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    createdAt: "2026-12-09T16:05:45.621Z",
    updatedAt: "2026-12-09T16:05:45.621Z",
  };
}

function approval(tool: string) {
  return {
    id: `approval-${tool}`,
    taskId: TASK_ID,
    tool,
    decision: "approved" as const,
    reason: null,
    actorId: "user-admin",
    createdAt: "2026-12-09T16:05:45.621Z",
  };
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A tiny state sequence: a decision flips the run to "resuming", the task read walks the supplied status sequence,
 * and the queue lists the run only while its latest read status is `awaiting_approval`. That is the server behaviour
 * the panel must not mistake for "nothing is waiting".
 */
function stubWire(input: { taskStatuses: Status[]; approvals: string[] }) {
  const calls: string[] = [];
  let currentStatus: Status = "awaiting_approval";
  let statusReads = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? "GET").toUpperCase();
      calls.push(`${method} ${url}`);

      if (url === DECISION_PATH && method === "PUT") {
        return json({ data: approval("generateLayoutDraft") });
      }
      if (url === TASK_PATH && method === "GET") {
        const next =
          input.taskStatuses[Math.min(statusReads, input.taskStatuses.length - 1)] ?? "pending";
        statusReads += 1;
        currentStatus = next;
        return json({
          data: task(
            next,
            next === "awaiting_approval" ? "Awaiting approval for: generateContentDraft" : null,
          ),
        });
      }
      if (url === QUEUE_PATH && method === "GET") {
        return json({
          data: {
            items:
              currentStatus === "awaiting_approval"
                ? [task(currentStatus, "Awaiting approval for: generateContentDraft")]
                : [],
            nextCursor: null,
          },
        });
      }
      if (url.startsWith(`${DECISION_PATH}?`) && method === "GET") {
        return json({ data: { items: input.approvals.map(approval), nextCursor: null } });
      }
      return json({ error: `unexpected ${method} ${url}` }, 404);
    }),
  );
  return calls;
}

interface Harness {
  state: Record<string, unknown>;
  queueSets: unknown[];
  setState: (path: string, value: unknown) => void;
}

function harness(): Harness {
  const state: Record<string, unknown> = {};
  const queueSets: unknown[] = [];
  return {
    state,
    queueSets,
    setState: (path: string, value: unknown) => {
      state[path] = value;
      if (path === ADMIN_STATE.agentReview.approvalQueue) queueSets.push(value);
    },
  };
}

beforeEach(() => {
  resetAgentReviewPagersForTests();
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("recordAgentToolApproval re-reads the queue after the run settles", () => {
  it("keeps the card after the first of two approvals, with the re-parked run and the remaining tool", async () => {
    // The first decision resumes the run (pending) and the executor re-parks it on the second tool.
    const calls = stubWire({
      taskStatuses: ["pending", "awaiting_approval"],
      approvals: ["generateLayoutDraft", "generateContentDraft"],
    });
    const { state, queueSets, setState } = harness();
    // The panel has loaded the queue before the operator can decide a tool; the pager holds that page.
    await agentReviewActions.loadAgentApprovalQueue({}, setState);
    const setsBeforeDecision = queueSets.length;
    expect(queueSets.at(-1)).toHaveLength(1);

    await agentReviewActions.recordAgentToolApproval(
      { taskId: TASK_ID, tool: "generateLayoutDraft", decision: "approved" },
      setState,
    );

    // One decision, one settled read of the run, then the queue: the card can no longer be emptied inside the window.
    expect(calls.filter((call) => call === `PUT ${DECISION_PATH}`)).toHaveLength(1);
    expect(calls.filter((call) => call === `GET ${TASK_PATH}`)).toHaveLength(2);
    // Every queue refresh after the decision keeps the card while the run re-parks; none paints empty.
    const afterDecision = queueSets.slice(setsBeforeDecision);
    expect(afterDecision.length).toBeGreaterThan(0);
    for (const snapshot of afterDecision) expect(snapshot).toHaveLength(1);
    const queue = state[ADMIN_STATE.agentReview.approvalQueue] as AgentTask[];
    expect(queue).toHaveLength(1);
    expect(queue[0]?.error).toBe("Awaiting approval for: generateContentDraft");
    // The decided row is re-read too, so the card can show both tools' decisions.
    const approvals = state[ADMIN_STATE.agentReview.approvals] as Record<
      string,
      { tool: string; decision: string }[]
    >;
    expect(approvals[TASK_ID]?.map((row) => `${row.tool}:${row.decision}`)).toEqual([
      "generateLayoutDraft:approved",
      "generateContentDraft:approved",
    ]);
  });

  it("lets the card go once the decided run is terminal", async () => {
    // The last decision resumes the run and it finishes; one empty read is not enough (it could be the resume window).
    const calls = stubWire({
      taskStatuses: ["running", "completed"],
      approvals: ["generateContentDraft"],
    });
    const { state, setState } = harness();

    await agentReviewActions.recordAgentToolApproval(
      { taskId: TASK_ID, tool: "generateContentDraft", decision: "approved" },
      setState,
    );

    expect(calls.filter((call) => call === `GET ${TASK_PATH}`)).toHaveLength(2);
    expect(state[ADMIN_STATE.agentReview.approvalQueue]).toEqual([]);
  });
});
