import { describe, expect, it } from "vitest";
import type { AgentTask } from "../../../auth/agents";
import { formatReviewer } from "./task-columns";

describe("run-history reviewer label", () => {
  const when = "2026-12-20T10:00:00.000Z";

  it("shows the directory display name, then email, and never the raw reviewer id", () => {
    const record = {
      actorId: "user-reviewer",
      actorType: "human",
      actor: { userId: "user-reviewer", displayName: "Ada Reviewer", email: "ada@example.test" },
      onBehalfOf: null,
      at: when,
    };
    const named = { approvedBy: record, rejectedBy: null } as AgentTask;
    const namedLabel = formatReviewer(named);
    expect(namedLabel).toContain("Ada Reviewer");
    expect(namedLabel).not.toContain("user-reviewer");

    const byEmail = {
      approvedBy: {
        ...record,
        actor: { userId: "user-reviewer", displayName: null, email: "ada@example.test" },
      },
      rejectedBy: null,
    } as AgentTask;
    expect(formatReviewer(byEmail)).toContain("ada@example.test");
  });

  it("falls back to the raw id only when no directory fields were projected", () => {
    const unresolved = {
      approvedBy: {
        actorId: "user-reviewer",
        actorType: "human",
        onBehalfOf: null,
        at: when,
      },
      rejectedBy: null,
    } as AgentTask;
    expect(formatReviewer(unresolved)).toContain("user-reviewer");
  });

  it("formats a rejectedBy reviewer with the same label rule", () => {
    const rejected = {
      approvedBy: null,
      rejectedBy: {
        actorId: "user-reviewer",
        actorType: "human",
        actor: { userId: "user-reviewer", displayName: null, email: "ada@example.test" },
        onBehalfOf: null,
        at: when,
      },
    } as AgentTask;
    expect(formatReviewer(rejected)).toContain("ada@example.test");
    expect(formatReviewer(rejected)).not.toContain("user-reviewer");
  });
});
