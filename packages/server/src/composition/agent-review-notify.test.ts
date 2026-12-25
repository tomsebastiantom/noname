import { AGENT_REVIEW_REQUESTED_TRIGGER } from "@noname/contracts";
import { NOTIFICATION_TRIGGERS } from "@noname/fixtures/notifications";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReviewRequestedEvent } from "../domains/agent/review-notify";
import type { TeamUser } from "../domains/auth/ports";
import { USER_STATE_ACTIVE, USER_STATE_INACTIVE } from "../domains/auth/scope/last-admin";
import type { NotifyInput } from "../domains/notifications/ports";
import { createAgentReviewRequestedHook } from "./agent-review-notify";

const swallowed = vi.hoisted(() => ({ noteSwallowed: vi.fn() }));
vi.mock("../platform/swallowed", () => swallowed);

const EVENT: AgentReviewRequestedEvent = {
  orgId: "org-1",
  runId: "run-1",
  requestId: "request-1",
  requestedBy: "requester",
  requestedAt: new Date("2026-12-21T12:00:00Z"),
  note: "please review",
  taskPrompt: "Build a landing page",
  registeredAgentId: "agent-1",
  drafts: [{ kind: "layout" }, { kind: "content" }, { kind: "layout" }],
};

function member(overrides: Partial<TeamUser> & { userId: string }): TeamUser {
  return {
    email: `${overrides.userId}@example.com`,
    displayName: `User ${overrides.userId}`,
    state: USER_STATE_ACTIVE,
    role: "editor",
    mfaEnrolled: false,
    ...overrides,
  };
}

function harness(
  options: {
    roster?: TeamUser[];
    ownerUserId?: string | null;
    listTeamUsers?: (orgId: string) => Promise<TeamUser[]>;
    findRegisteredAgent?: (
      orgId: string,
      registeredAgentId: string,
    ) => Promise<{ ownerUserId: string | null } | null>;
    notify?: (orgId: string, input: NotifyInput) => Promise<unknown>;
  } = {},
) {
  const deps = {
    notify: vi.fn(
      options.notify ??
        (async (_orgId: string, _input: NotifyInput) => ({ deliveryId: "d", jobId: "d" })),
    ),
    listTeamUsers: vi.fn(options.listTeamUsers ?? (async () => options.roster ?? [])),
    findRegisteredAgent: vi.fn(
      options.findRegisteredAgent ?? (async () => ({ ownerUserId: options.ownerUserId ?? null })),
    ),
  };
  return { ...deps, hook: createAgentReviewRequestedHook(deps) };
}

/** The userId + channel of every send, so assertions name recipients, not call order. */
function sentTo(notify: ReturnType<typeof vi.fn>): string[] {
  return notify.mock.calls
    .map(([, input]) => `${(input as NotifyInput).userId}:${(input as NotifyInput).channel}`)
    .sort();
}

beforeEach(() => {
  swallowed.noteSwallowed.mockReset();
});

describe("AR-AA-NOTIFY review-request notification hook", () => {
  it("notifies agent admins and the registered agent's owner, once per channel, excluding the requester", async () => {
    const { notify, listTeamUsers, findRegisteredAgent, hook } = harness({
      ownerUserId: "owner-1",
      roster: [
        member({ userId: "admin-1", role: "admin" }),
        member({ userId: "owner-1", role: "editor" }),
        member({ userId: "requester", role: "admin" }),
        member({ userId: "bystander", role: "editor" }),
        member({ userId: "inactive-admin", role: "admin", state: USER_STATE_INACTIVE }),
        // The same person appearing twice is still one recipient per channel.
        member({ userId: "admin-1", role: "admin" }),
      ],
    });

    await hook(EVENT);

    expect(listTeamUsers).toHaveBeenCalledWith("org-1");
    expect(findRegisteredAgent).toHaveBeenCalledWith("org-1", "agent-1");
    expect(sentTo(notify)).toEqual([
      "admin-1:email",
      "admin-1:in_app",
      "owner-1:email",
      "owner-1:in_app",
    ]);
    expect(notify).toHaveBeenCalledTimes(4);
    const userIds = new Set(notify.mock.calls.map(([, input]) => (input as NotifyInput).userId));
    expect(userIds.has("requester")).toBe(false);
    expect(userIds.has("bystander")).toBe(false);
    expect(userIds.has("inactive-admin")).toBe(false);
    expect(swallowed.noteSwallowed).not.toHaveBeenCalled();

    const adminEmail = notify.mock.calls.find(
      ([, input]) =>
        (input as NotifyInput).userId === "admin-1" && (input as NotifyInput).channel === "email",
    )?.[1] as NotifyInput;
    expect(adminEmail).toMatchObject({
      trigger: "agent-review-requested",
      to: "admin-1@example.com",
      userId: "admin-1",
      channel: "email",
      idempotencyKey: "agent-review-requested:request-1:admin-1:email",
      variables: {
        name: "User admin-1",
        requester: "User requester",
        runTitle: "Build a landing page",
        prompt: "Build a landing page",
        draftCount: "3",
        draftKinds: "content, layout",
        note: "please review",
      },
    });
    expect(AGENT_REVIEW_REQUESTED_TRIGGER).toBe(NOTIFICATION_TRIGGERS.agentReviewRequested);
    expect(AGENT_REVIEW_REQUESTED_TRIGGER).toBe("agent-review-requested");

    for (const [, input] of notify.mock.calls) {
      const call = input as NotifyInput;
      expect(call.idempotencyKey).toBe(
        `agent-review-requested:request-1:${call.userId}:${call.channel}`,
      );
    }
  });

  it("uses neutral requester copy when the requester is absent from the roster", async () => {
    const { notify, hook } = harness({
      roster: [member({ userId: "admin-1", role: "admin" })],
    });

    await hook(EVENT);

    const adminEmail = notify.mock.calls.find(
      ([, input]) =>
        (input as NotifyInput).userId === "admin-1" && (input as NotifyInput).channel === "email",
    )?.[1] as NotifyInput;
    expect(adminEmail.variables.requester).toBe("A reviewer");
    expect(adminEmail.variables.requester).not.toBe(EVENT.requestedBy);
  });

  it("sends nothing when nobody is eligible", async () => {
    const { notify, hook } = harness({
      ownerUserId: "inactive-owner",
      roster: [
        member({ userId: "requester", role: "admin" }),
        member({ userId: "bystander", role: "editor" }),
        member({ userId: "inactive-admin", role: "admin", state: USER_STATE_INACTIVE }),
        member({ userId: "inactive-owner", role: "editor", state: USER_STATE_INACTIVE }),
      ],
    });

    await hook(EVENT);

    expect(notify).not.toHaveBeenCalled();
    expect(swallowed.noteSwallowed).not.toHaveBeenCalled();
  });

  it("sends in-app to an eligible reviewer without an email and skips the email channel", async () => {
    const { notify, hook } = harness({
      roster: [member({ userId: "admin-no-email", role: "admin", email: "" })],
    });

    await hook(EVENT);

    expect(sentTo(notify)).toEqual(["admin-no-email:in_app"]);
    expect(notify).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        trigger: AGENT_REVIEW_REQUESTED_TRIGGER,
        to: "",
        userId: "admin-no-email",
        channel: "in_app",
        idempotencyKey: "agent-review-requested:request-1:admin-no-email:in_app",
        variables: expect.objectContaining({ name: "User admin-no-email" }),
      }),
    );
  });

  it("records a failed send and still attempts the remaining recipients and channels", async () => {
    const failure = new Error("provider down");
    let attempts = 0;
    const { notify, hook } = harness({
      ownerUserId: "owner-1",
      roster: [
        member({ userId: "admin-1", role: "admin" }),
        member({ userId: "owner-1", role: "editor" }),
      ],
      notify: async () => {
        attempts += 1;
        if (attempts === 1) throw failure;
        return { deliveryId: "d", jobId: "d" };
      },
    });

    await expect(hook(EVENT)).resolves.toBeUndefined();

    expect(notify).toHaveBeenCalledTimes(4);
    expect(swallowed.noteSwallowed).toHaveBeenCalledTimes(1);
    expect(swallowed.noteSwallowed).toHaveBeenCalledWith("agent.review-notify", failure);
  });

  it("records a roster read failure without throwing and sends nothing", async () => {
    const failure = new Error("idp down");
    const { notify, hook } = harness({
      listTeamUsers: async () => {
        throw failure;
      },
    });

    await expect(hook(EVENT)).resolves.toBeUndefined();

    expect(notify).not.toHaveBeenCalled();
    expect(swallowed.noteSwallowed).toHaveBeenCalledWith("agent.review-notify", failure);
  });

  it("records an agent lookup failure but still notifies agent admins", async () => {
    const failure = new Error("registry down");
    const { notify, hook } = harness({
      roster: [member({ userId: "admin-1", role: "admin" })],
      findRegisteredAgent: async () => {
        throw failure;
      },
    });

    await expect(hook(EVENT)).resolves.toBeUndefined();

    expect(swallowed.noteSwallowed).toHaveBeenCalledWith("agent.review-notify", failure);
    expect(sentTo(notify)).toEqual(["admin-1:email", "admin-1:in_app"]);
  });
});
