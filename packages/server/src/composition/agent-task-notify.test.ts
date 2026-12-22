import { describe, expect, it, vi } from "vitest";
import { createAgentTaskCompletedHook } from "./agent-task-notify";

function completed(taskId: string) {
  return {
    orgId: "org-1",
    taskId,
    type: "orchestrate",
    prompt: "Build a landing page",
    input: { notify: { to: "jane@example.com", userId: "user-1" } },
    output: { stoppedReason: "completed" },
    model: "test-model",
    tokens: 1,
  };
}

describe("createAgentTaskCompletedHook", () => {
  it("keys completion notifications by task id, not only type and recipient", async () => {
    const notify = vi.fn(async () => undefined);
    const hook = createAgentTaskCompletedHook(notify);
    if (!hook) throw new Error("hook missing");

    await hook(completed("task-1"));
    await hook(completed("task-2"));

    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[0]?.[1]).toMatchObject({
      idempotencyKey: "agent-task:orchestrate:task-1:user-1",
    });
    expect(notify.mock.calls[1]?.[1]).toMatchObject({
      idempotencyKey: "agent-task:orchestrate:task-2:user-1",
    });
  });
});
