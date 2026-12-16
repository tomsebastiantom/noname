import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { PLATFORM_AUDIT_CURSOR_KIND, platformAuditFingerprint } from "../pagination";

vi.mock("../../../kernel/auth/http/platform-guard", () => ({
  requirePlatformOperator: vi.fn(),
}));

import { requirePlatformOperator } from "../../auth/http/middleware";
import { createPlatformAuditRoutes } from "./platform-audit";

const CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});
const AUDIT_ID = "00000000-0000-4000-8000-000000000001";

const event = {
  id: "audit-1",
  orgId: "org-a",
  sequence: 1,
  prevHash: null,
  hash: "hash-1",
  action: "platform.release.tenant_promoted",
  actorType: "service" as const,
  actorId: "operator-1",
  subjectType: "tenant.storefront",
  subjectId: "org-a",
  reason: null,
  metadata: {},
  occurredAt: new Date("2026-11-12T00:00:00.000Z"),
  correlationId: null,
  idempotencyKey: null,
  recordedAt: new Date("2026-11-12T00:00:00.000Z"),
};

function app(events = [event], nextCursor: string | null = null) {
  const listAuditAcrossPage = vi.fn(async () => ({ items: events, nextCursor }));
  const routes = createPlatformAuditRoutes(
    { listAuditAcrossPage } as never,
    { cursorCodec: CODEC },
  );
  const instance = new Hono();
  instance.route("/audit", routes);
  instance.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return { instance, listAuditAcrossPage };
}

beforeEach(() => {
  vi.mocked(requirePlatformOperator).mockResolvedValue({
    userId: "operator-1",
    roles: ["platform_operator"],
    permissions: [PERMISSIONS.PLATFORM_AUDIT_READ],
  });
});

describe("platform audit", () => {
  it("returns a cursor page with the applied filters", async () => {
    const { instance, listAuditAcrossPage } = app([event], "next-audit");
    const response = await instance.request(
      "/audit?orgId=org-a&action=platform.release.tenant_promoted",
    );

    expect(response.status).toBe(200);
    expect(listAuditAcrossPage).toHaveBeenCalledWith(
      { orgId: "org-a", action: "platform.release.tenant_promoted" },
      { limit: 50, position: null },
    );
    const body = (await response.json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null; count?: number };
    };
    expect(body.data.items.map((item) => item.id)).toEqual(["audit-1"]);
    expect(body.data.nextCursor).toBe("next-audit");
    expect(body.data).not.toHaveProperty("count");
    expect(body.data).not.toHaveProperty("events");
  });

  it("decodes a cursor against the filter binding and passes the typed position", async () => {
    const { instance, listAuditAcrossPage } = app([], null);
    const cursor = CODEC.encode({
      kind: PLATFORM_AUDIT_CURSOR_KIND,
      fingerprint: platformAuditFingerprint({ orgId: "org-a" }),
      position: ["2026-11-12T00:00:00.000000", AUDIT_ID],
    });
    const response = await instance.request(`/audit?orgId=org-a&cursor=${cursor}`);

    expect(response.status).toBe(200);
    expect(listAuditAcrossPage).toHaveBeenCalledWith(
      { orgId: "org-a" },
      { limit: 50, position: ["2026-11-12T00:00:00.000000", AUDIT_ID] },
    );

    const wrongQuery = await instance.request(`/audit?orgId=org-b&cursor=${cursor}`);
    expect(wrongQuery.status).toBe(400);
    expect(((await wrongQuery.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
  });

  it("refuses the legacy offset param and names an invalid limit", async () => {
    const { instance } = app();
    const legacy = await instance.request("/audit?offset=10");
    const invalidLimit = await instance.request("/audit?limit=0");

    expect(legacy.status).toBe(400);
    expect(invalidLimit.status).toBe(400);
    expect(((await invalidLimit.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
  });

  it("exports one NDJSON page with a next-cursor header, one event per line", async () => {
    const { instance } = app([event, { ...event, id: "audit-2", orgId: "org-b" }], "next-audit");
    const response = await instance.request("/audit?format=ndjson");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(response.headers.get("x-next-cursor")).toBe("next-audit");
    const lines = (await response.text()).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ orgId: "org-b" });
  });

  it("rejects a caller without PLATFORM_AUDIT_READ", async () => {
    vi.mocked(requirePlatformOperator).mockResolvedValue({
      userId: "tenant-admin",
      roles: [],
      permissions: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    const { instance } = app();
    expect((await instance.request("/audit")).status).toBe(403);
  });

  it("rejects an invalid time range", async () => {
    const { instance } = app();
    expect((await instance.request("/audit?from=not-a-date")).status).toBe(400);
  });
});
