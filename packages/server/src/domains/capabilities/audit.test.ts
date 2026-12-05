import { describe, expect, it } from "vitest";
import {
  type CapabilityCallAuditEvent,
  createEvidenceCapabilityAudit,
  recordCapabilityCall,
} from "./audit";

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

  it("never fails the call it describes when the sink fails or is absent", async () => {
    await expect(
      recordCapabilityCall(async () => {
        throw new Error("audit store is down");
      }, denied),
    ).resolves.toBeUndefined();
    await expect(recordCapabilityCall(undefined, denied)).resolves.toBeUndefined();
  });
});
