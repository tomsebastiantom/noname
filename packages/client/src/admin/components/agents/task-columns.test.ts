import { describe, expect, it } from "vitest";
import type { AgentTask } from "../../../auth/agents";
import { formatReviewer } from "./task-columns";

const UNKNOWN = "Unknown user";

describe("run-history reviewer label", () => {
  const when = "2026-12-20T10:00:00.000Z";

  it("shows the directory display name, then email, and never the raw reviewer id", () => {
    const record = {
      actorType: "human",
      actor: { userId: "user-reviewer", displayName: "Ada Reviewer", email: "ada@example.test" },
      at: when,
    };
    const named = { approvedBy: record, rejectedBy: null } as AgentTask;
    const namedLabel = formatReviewer(named, UNKNOWN);
    expect(namedLabel).toContain("Ada Reviewer");
    expect(namedLabel).not.toContain("user-reviewer");

    const byEmail = {
      approvedBy: {
        ...record,
        actor: { userId: "user-reviewer", displayName: null, email: "ada@example.test" },
      },
      rejectedBy: null,
    } as AgentTask;
    expect(formatReviewer(byEmail, UNKNOWN)).toContain("ada@example.test");
  });

  it("uses neutral copy, never the raw id, when no directory fields were projected", () => {
    const unresolved = {
      approvedBy: {
        actorType: "human",
        actor: { userId: "user-reviewer", displayName: null, email: null },
        at: when,
      },
      rejectedBy: null,
    } as AgentTask;
    const label = formatReviewer(unresolved, UNKNOWN);
    expect(label).toContain(UNKNOWN);
    expect(label).not.toContain("user-reviewer");
  });

  it("formats a rejectedBy reviewer with the same label rule", () => {
    const rejected = {
      approvedBy: null,
      rejectedBy: {
        actorType: "human",
        actor: { userId: "user-reviewer", displayName: null, email: "ada@example.test" },
        at: when,
      },
    } as AgentTask;
    expect(formatReviewer(rejected, UNKNOWN)).toContain("ada@example.test");
    expect(formatReviewer(rejected, UNKNOWN)).not.toContain("user-reviewer");
  });
});
