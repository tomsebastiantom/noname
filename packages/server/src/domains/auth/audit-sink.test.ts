import { describe, expect, it, vi } from "vitest";
import { authAuditSink, lateBoundAuthAuditSink } from "./audit-sink";

/**
 * D-021 residual 6: the bootstrap sink's attribution defaults had no unit test.
 *
 * Token issuance omits actor/subject types and must keep the platform-token pair; lifecycle rows name a human acting
 * on a human and must not be swept back into the default. `occurredAt` is part of the evidence input so routing it
 * through the same sink cannot silently drop it.
 */
describe("auth audit sink", () => {
  it("defaults token issuance to service acting on platform.token", async () => {
    const evidence = { audit: vi.fn(async () => undefined) };
    const sink = authAuditSink(evidence as never);

    await sink({
      orgId: "org-1",
      action: "platform.token.issued",
      actorId: "auth",
      subjectId: "platform-token",
      metadata: { tokenHash: "abc" },
    });

    expect(evidence.audit).toHaveBeenCalledWith({
      orgId: "org-1",
      action: "platform.token.issued",
      actorType: "service",
      actorId: "auth",
      subjectType: "platform.token",
      subjectId: "platform-token",
      metadata: { tokenHash: "abc" },
    });
  });

  it("preserves explicit human attribution, occurrence time and idempotency", async () => {
    const evidence = { audit: vi.fn(async () => undefined) };
    const sink = authAuditSink(evidence as never);
    const occurredAt = new Date("2026-12-25T12:00:00.000Z");

    await sink({
      orgId: "org-1",
      action: "auth.user.deactivated",
      actorType: "user",
      actorId: "admin-1",
      subjectType: "user",
      subjectId: "user-1",
      metadata: {
        targetEmail: "user@example.com",
        before: { state: "USER_STATE_ACTIVE", role: "editor" },
        after: { state: "USER_STATE_INACTIVE", role: "editor" },
      },
      occurredAt,
      idempotencyKey: "auth.lifecycle:attempt-1",
    });

    expect(evidence.audit).toHaveBeenCalledWith({
      orgId: "org-1",
      action: "auth.user.deactivated",
      actorType: "user",
      actorId: "admin-1",
      subjectType: "user",
      subjectId: "user-1",
      metadata: {
        targetEmail: "user@example.com",
        before: { state: "USER_STATE_ACTIVE", role: "editor" },
        after: { state: "USER_STATE_INACTIVE", role: "editor" },
      },
      occurredAt,
      idempotencyKey: "auth.lifecycle:attempt-1",
    });
  });

  it("late-binds the evidence service and refuses before it is mounted", async () => {
    const evidence = { audit: vi.fn(async () => undefined) };
    let current: typeof evidence | undefined;
    const sink = lateBoundAuthAuditSink(() => current);

    await expect(
      sink({
        orgId: "org-1",
        action: "platform.token.issued",
        actorId: "auth",
        subjectId: "platform-token",
      }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    current = evidence;
    await sink({
      orgId: "org-1",
      action: "platform.token.issued",
      actorId: "auth",
      subjectId: "platform-token",
    });
    expect(evidence.audit).toHaveBeenCalledTimes(1);
  });
});
