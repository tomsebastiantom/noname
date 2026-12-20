import { afterEach, describe, expect, it, vi } from "vitest";
import { noteSwallowed } from "../../platform/swallowed";
import {
  type CapabilityCallAuditEvent,
  createEvidenceCapabilityAudit,
  recordCapabilityCall,
} from "./audit";

vi.mock("../../platform/swallowed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/swallowed")>();
  return { ...actual, noteSwallowed: vi.fn(actual.noteSwallowed) };
});

const denied: CapabilityCallAuditEvent = {
  orgId: "org-1",
  capability: "commerce.checkout",
  surface: "mcp",
  outcome: "denied",
  status: 401,
  requestId: "req-1",
  reason: "Authentication required",
};

describe("capability call audit", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps an authenticated call to one evidence audit event", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const audit = createEvidenceCapabilityAudit(async (input) => {
      writes.push(input as Record<string, unknown>);
      return {};
    });
    await audit({
      orgId: "org-1",
      actorId: "user-1",
      capability: "commerce.orders.get",
      surface: "http",
      outcome: "allowed",
      status: 200,
      requestId: "req-1",
    });
    expect(writes[0]).toMatchObject({
      orgId: "org-1",
      action: "capability.call",
      actorType: "user",
      actorId: "user-1",
      subjectType: "capability",
      subjectId: "commerce.orders.get",
      correlationId: "req-1",
      metadata: { surface: "http", outcome: "allowed", status: 200 },
    });
    expect(writes[0]?.reason).toBeUndefined();
  });

  it("names an anonymous public caller as the system and carries a denial reason", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const audit = createEvidenceCapabilityAudit(async (input) => {
      writes.push(input as Record<string, unknown>);
      return {};
    });
    await audit(denied);
    expect(writes[0]).toMatchObject({
      actorType: "system",
      reason: "Authentication required",
      metadata: { surface: "mcp", outcome: "denied", status: 401 },
    });
    expect(writes[0]).not.toHaveProperty("actorId");
  });

  it("counts a failing sink instead of failing the call it describes", async () => {
    await expect(
      recordCapabilityCall(async () => {
        throw new Error("audit store is down");
      }, denied),
    ).resolves.toBeUndefined();
    expect(noteSwallowed).toHaveBeenCalledWith("capabilities.audit", expect.any(Error));
  });

  it("records the prepared actor and run attribution in the evidence metadata (AR-B1)", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const audit = createEvidenceCapabilityAudit(async (input) => {
      writes.push(input as Record<string, unknown>);
      return {};
    });
    const actor = {
      userId: "user-1",
      agent: { kind: "internal" as const, id: "site_builder" },
      grantId: "grant-1",
      channel: "internal" as const,
    };
    const run = { runId: "run-1", rootRunId: "run-1", depth: 0 };

    await audit({
      orgId: "org-1",
      actorId: "user-1",
      capability: "commerce.orders.get",
      surface: "internal",
      outcome: "allowed",
      status: 200,
      requestId: "req-1",
      actor,
      run,
    });

    expect(writes[0]).toMatchObject({
      action: "capability.call",
      metadata: {
        surface: "internal",
        outcome: "allowed",
        status: 200,
        actor,
        run,
      },
    });
  });

  it("names connection, user and channel for an external MCP call (AR-B3)", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const audit = createEvidenceCapabilityAudit(async (input) => {
      writes.push(input as Record<string, unknown>);
      return {};
    });
    const actor = {
      userId: "user-1",
      agent: { kind: "external" as const, id: "connection-1" },
      grantId: "connection-1",
      channel: "mcp" as const,
    };
    const run = { runId: "connection-1", rootRunId: "connection-1", depth: 0 };

    await audit({
      orgId: "org-1",
      actorId: "user-1",
      capability: "commerce.orders.get",
      surface: "mcp",
      outcome: "allowed",
      status: 200,
      requestId: "req-1",
      actor,
      run,
    });

    expect(writes[0]).toMatchObject({
      action: "capability.call",
      actorType: "user",
      actorId: "user-1",
      metadata: {
        surface: "mcp",
        outcome: "allowed",
        status: 200,
        actor,
        run,
        connectionId: "connection-1",
        userId: "user-1",
        channel: "mcp",
      },
    });
  });

  it("treats a missing sink as a no-op (the transports report it at registration)", async () => {
    await expect(recordCapabilityCall(undefined, denied)).resolves.toBeUndefined();
  });
});
