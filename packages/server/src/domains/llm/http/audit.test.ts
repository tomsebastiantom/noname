import { PERMISSIONS } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type LlmAuditEvent, writeLlmAudit } from "./audit";
import {
  ADMIN_USER,
  ALL_ORG_PERMISSIONS,
  createOrgHarness,
  createPlatformHarness,
  PLATFORM_OPERATOR_PERMISSIONS,
  readJson,
} from "./test-harness.test-helper";

const noteSwallowedMock = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/swallowed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/swallowed")>();
  return { ...actual, noteSwallowed: noteSwallowedMock };
});

const authState = vi.hoisted(() => ({
  operator: {
    userId: "operator-1",
    roles: ["platform_operator"],
    permissions: [] as string[],
  },
}));

vi.mock("../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => ({
    type: "human",
    userId: "admin-1",
    permissions: ["integrations:manage", "agent:manage", "auth:manage", "content:draft_write"],
    verticalPermissions: [],
    userToken: "user-token",
  })),
  requirePlatformOperator: vi.fn(async () => ({
    userId: authState.operator.userId,
    roles: authState.operator.roles,
    permissions: authState.operator.permissions,
  })),
  requireHumanPermission: vi.fn(),
  requirePermission: vi.fn(),
}));

const EVENT: LlmAuditEvent = {
  orgId: "org-1",
  action: "llm.provider.created",
  actorType: "user",
  actorId: "admin-1",
  subjectType: "llm.provider",
  subjectId: "prov-1",
  metadata: { providerId: "prov-1" },
};

describe("writeLlmAudit (audit-failure behaviour)", () => {
  it("passes the event to the sink and resolves when the sink succeeds", async () => {
    const sink = vi.fn(async () => ({ id: "audit-1" }));
    await expect(writeLlmAudit(sink, EVENT)).resolves.toBeUndefined();
    expect(sink).toHaveBeenCalledWith(EVENT);
  });

  it("reports a rejecting sink through noteSwallowed and still resolves (no throw)", async () => {
    const cause = new Error("evidence unavailable");
    const sink = vi.fn(async () => {
      throw cause;
    });
    await expect(writeLlmAudit(sink, EVENT)).resolves.toBeUndefined();
    expect(noteSwallowedMock).toHaveBeenCalledWith("llm.http.audit", cause);
  });
});

describe("mutations survive an audit-outage (reported, not masked)", () => {
  beforeEach(() => {
    noteSwallowedMock.mockClear();
    authState.operator = {
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: [...PLATFORM_OPERATOR_PERMISSIONS],
    };
  });

  it("commits an org provider create (201) even when the audit sink rejects", async () => {
    const h = createOrgHarness({ auditFailure: new Error("audit down") });
    const res = await h.app.request("/api/integrations/org-1/llm/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Audit Outage", kind: "anthropic", baseUrl: null }),
    });
    expect(res.status).toBe(201);
    expect((await readJson(res)).data).toMatchObject({ name: "Audit Outage", scope: "org" });
    // The row is committed; the audit write was attempted and reported, not silently dropped.
    expect(h.auditEvents).toHaveLength(1);
    expect(h.auditEvents[0]).toMatchObject({ action: "llm.provider.created" });
    expect(noteSwallowedMock).toHaveBeenCalledWith("llm.http.audit", expect.any(Error));
    expect([...h.storage.state.providers.values()].some((p) => p.name === "Audit Outage")).toBe(
      true,
    );
    expect(h.auditEvents.every((event) => event.actorId === ADMIN_USER)).toBe(true);
  });

  it("commits a platform policy update (200) even when the audit sink rejects", async () => {
    const h = createPlatformHarness({ auditFailure: new Error("audit down") });
    const res = await h.app.request("/api/platform/llm/policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hardCaps: { monthlyTokens: 5000 } }),
    });
    expect(res.status).toBe(200);
    expect((await readJson(res)).data.hardCaps).toEqual({ monthlyTokens: 5000 });
    expect(h.storage.state.platformPolicy?.hardCaps).toEqual({ monthlyTokens: 5000 });
    expect(h.auditEvents).toHaveLength(1);
    expect(h.auditEvents[0]).toMatchObject({
      action: "platform.llm.policy.updated",
      actorType: "service",
      actorId: "operator-1",
    });
    expect(noteSwallowedMock).toHaveBeenCalledWith("llm.http.audit", expect.any(Error));
  });

  it("does not write an audit row when the mutation itself fails", async () => {
    const h = createOrgHarness();
    const res = await h.app.request("/api/integrations/org-1/llm/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "", kind: "anthropic" }),
    });
    expect(res.status).toBe(400);
    expect(h.auditEvents).toEqual([]);
    expect(noteSwallowedMock).not.toHaveBeenCalled();
  });

  it("keeps the permission constants aligned with the harness", () => {
    expect(ALL_ORG_PERMISSIONS).toContain(PERMISSIONS.INTEGRATIONS_MANAGE);
    expect(PLATFORM_OPERATOR_PERMISSIONS).toContain(PERMISSIONS.PLATFORM_LLM_MANAGE);
  });
});
