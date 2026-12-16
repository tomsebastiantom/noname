import type { PermissionKey } from "@noname/auth";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { type Context, Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../kernel/http/pagination";
import {
  EVIDENCE_LINKS_CURSOR_KIND,
  evidenceLinksFingerprint,
  evidenceRecordsFingerprint,
} from "../pagination";
import type { EvidenceAuditEvent, EvidenceRecord, EvidenceService } from "../ports";
import { createEvidenceRoutes, type EvidenceRouteOptions } from "./routes";

vi.mock("../../../kernel/auth/http/guards", () => {
  const check = vi.fn(async (context: Context, permission: PermissionKey) => {
    if (context.req.header("x-order-view") === "allowed") {
      return { userId: "user-test", userToken: "token", permissions: [permission] };
    }
    return context.json({ error: "Forbidden" }, 403);
  });

  return {
    requirePermission: check,
    requireActorPermission: check,
    requireHumanPermission: check,
  };
});

const TEST_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});

function record(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    id: "note-record",
    orgId: "org-test",
    type: "note.created",
    schemaVersion: 1,
    subjectType: "note",
    subjectId: "note-1",
    data: {},
    source: "notes",
    occurredAt: new Date("2026-12-05T00:00:00.000Z"),
    recordedAt: new Date("2026-12-05T00:00:00.000Z"),
    correlationId: null,
    causationId: null,
    idempotencyKey: null,
    integrityHash: null,
    ...overrides,
  };
}

function auditEvent(overrides: Partial<EvidenceAuditEvent> = {}): EvidenceAuditEvent {
  return {
    id: "audit-1",
    orgId: "org-test",
    sequence: 1,
    prevHash: null,
    hash: "hash-1",
    action: "note.read",
    actorType: "user",
    actorId: "user-1",
    subjectType: "note",
    subjectId: "note-1",
    reason: null,
    metadata: {},
    occurredAt: new Date("2026-12-05T00:00:00.000Z"),
    correlationId: null,
    idempotencyKey: null,
    recordedAt: new Date("2026-12-05T00:00:00.000Z"),
    ...overrides,
  };
}

function createTestApp(service: EvidenceService, options?: EvidenceRouteOptions) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-test");
    c.set("userId", "user-test");
    c.set("role", "admin");
    await next();
  });
  app.route(
    "/evidence",
    createEvidenceRoutes(service, { ...options, cursorCodec: TEST_CODEC }),
  );
  app.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return app;
}

function service(): EvidenceService {
  return {
    appendRecord: vi.fn(),
    appendActivity: vi.fn(),
    link: vi.fn(),
    audit: vi.fn(),
    auditInTransaction: vi.fn(),
    listRecords: vi.fn(async () => []),
    listRecordsPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    findRecord: vi.fn(async () => null),
    listLinksPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    listAudit: vi.fn(async () => []),
    listAuditPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    listAuditAcross: vi.fn(async () => []),
    listAuditAcrossPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    listAuditChainPage: vi.fn(async () => []),
  };
}

describe("evidence routes", () => {
  it("scopes record reads to the authenticated organization and returns a cursor page", async () => {
    const evidence = service();
    vi.mocked(evidence.listRecordsPage).mockResolvedValue({
      items: [record()],
      nextCursor: "next-token",
    });
    const response = await createTestApp(evidence).request(
      "/evidence/records?type=commerce.order.created&subjectId=order-1&limit=10",
    );

    expect(response.status).toBe(200);
    expect(evidence.listRecordsPage).toHaveBeenCalledWith(
      {
        orgId: "org-test",
        type: "commerce.order.created",
        subjectId: "order-1",
        excludeTypes: [],
        excludeSubjectTypes: [],
      },
      { limit: 10, position: null },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { items: [{ id: "note-record" }], nextCursor: "next-token" },
    });
  });

  it("does not expose browser-facing evidence writers", async () => {
    const evidence = service();
    const response = await createTestApp(evidence).request("/evidence/records", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orgId: "attacker-org",
        type: "commerce.order.created",
        subjectType: "commerce.order",
        subjectId: "order-1",
        data: { total: 100 },
        source: "browser",
      }),
    });

    expect(response.status).toBe(404);
    expect(evidence.appendRecord).not.toHaveBeenCalled();
  });

  it("validates UUID link endpoints and list limits; a valid large limit is capped", async () => {
    const evidence = service();
    const app = createTestApp(evidence);
    const invalidLink = await app.request("/evidence/links/not-a-uuid");
    const invalidLimit = await app.request("/evidence/records?limit=0");
    const capped = await app.request("/evidence/records?limit=9999");

    expect(invalidLink.status).toBe(400);
    expect(invalidLimit.status).toBe(400);
    expect(((await invalidLimit.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
    expect(capped.status).toBe(200);
    expect(evidence.listRecordsPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ orgId: "org-test" }),
      { limit: 100, position: null },
    );
  });

  it("refuses legacy offset params and cursor tokens bound to another query", async () => {
    const evidence = service();
    const app = createTestApp(evidence);
    const legacy = await app.request("/evidence/records?offset=10");
    expect(legacy.status).toBe(400);
    expect(((await legacy.json()) as { code?: string }).code).toBe("VALIDATION_ERROR");

    const wrongQuery = TEST_CODEC.encode({
      kind: "evidence.records",
      fingerprint: evidenceRecordsFingerprint({ type: "note.created" }),
      position: ["2026-12-05T00:00:00.000000", "00000000-0000-4000-8000-000000000001"],
    });
    const refused = await app.request(
      `/evidence/records?type=other.created&cursor=${wrongQuery}`,
    );
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
  });

  it("passes permission-derived exclusions to the store for broad generic Evidence reads", async () => {
    const evidence = service();
    vi.mocked(evidence.listRecordsPage).mockResolvedValue({
      items: [record()],
      nextCursor: null,
    });
    const app = createTestApp(evidence, {
      permissionsByRecordType: { "commerce.order.created": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
      permissionsBySubjectType: { "commerce.order": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
    });

    const response = await app.request("/evidence/records");
    expect(response.status).toBe(200);
    expect(evidence.listRecordsPage).toHaveBeenCalledWith(
      {
        orgId: "org-test",
        excludeTypes: ["commerce.order.created"],
        excludeSubjectTypes: ["commerce.order"],
      },
      { limit: 50, position: null },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { items: [{ id: "note-record", subjectType: "note" }], nextCursor: null },
    });
  });

  it("requires Commerce view permission for direct Evidence and link reads", async () => {
    const evidence = service();
    vi.mocked(evidence.findRecord).mockResolvedValue(record({ subjectType: "commerce.order" }));
    const app = createTestApp(evidence, {
      permissionsByRecordType: { "commerce.order.created": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
      permissionsBySubjectType: { "commerce.order": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
    });

    const recordResponse = await app.request("/evidence/records?type=commerce.order.created");
    const linkResponse = await app.request("/evidence/links/00000000-0000-4000-8000-000000000001");
    expect(recordResponse.status).toBe(403);
    expect(linkResponse.status).toBe(403);
    expect(evidence.listLinksPage).not.toHaveBeenCalled();
  });

  it("passes permission-derived endpoint exclusions to the link page query", async () => {
    const evidence = service();
    const recordId = "00000000-0000-4000-8000-000000000001";
    const app = createTestApp(evidence, {
      permissionsByRecordType: { "commerce.order.created": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
      permissionsBySubjectType: { "commerce.order": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
    });

    const response = await app.request(`/evidence/links/${recordId}?limit=5`);
    expect(response.status).toBe(200);
    expect(evidence.listLinksPage).toHaveBeenCalledWith(
      "org-test",
      recordId,
      {
        excludeRecordTypes: ["commerce.order.created"],
        excludeSubjectTypes: ["commerce.order"],
      },
      { limit: 5, position: null },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { items: [], nextCursor: null },
    });
  });

  it("pages links with a record-bound cursor and refuses another record's or query's cursor", async () => {
    const evidence = service();
    const recordId = "00000000-0000-4000-8000-000000000001";
    const otherRecordId = "00000000-0000-4000-8000-000000000002";
    const position = ["2026-12-05T00:00:00.000000", "00000000-0000-4000-8000-000000000003"] as const;
    const app = createTestApp(evidence);

    const otherRecordCursor = TEST_CODEC.encode({
      kind: EVIDENCE_LINKS_CURSOR_KIND,
      fingerprint: evidenceLinksFingerprint(otherRecordId),
      position: [...position],
    });
    const wrongRecord = await app.request(
      `/evidence/links/${recordId}?cursor=${otherRecordCursor}`,
    );
    expect(wrongRecord.status).toBe(400);
    expect(((await wrongRecord.json()) as { code?: string }).code).toBe("INVALID_CURSOR");

    const cursor = TEST_CODEC.encode({
      kind: EVIDENCE_LINKS_CURSOR_KIND,
      fingerprint: evidenceLinksFingerprint(recordId),
      position: [...position],
    });
    const response = await app.request(`/evidence/links/${recordId}?limit=10&cursor=${cursor}`);
    expect(response.status).toBe(200);
    expect(evidence.listLinksPage).toHaveBeenCalledWith(
      "org-test",
      recordId,
      { excludeRecordTypes: [], excludeSubjectTypes: [] },
      { limit: 10, position: [...position] },
    );
  });

  it("refuses legacy offset params and names an invalid link limit", async () => {
    const evidence = service();
    const app = createTestApp(evidence);
    const recordId = "00000000-0000-4000-8000-000000000001";

    const legacy = await app.request(`/evidence/links/${recordId}?offset=5`);
    expect(legacy.status).toBe(400);
    expect(((await legacy.json()) as { code?: string }).code).toBe("VALIDATION_ERROR");

    const invalidLimit = await app.request(`/evidence/links/${recordId}?limit=0`);
    expect(invalidLimit.status).toBe(400);
    expect(((await invalidLimit.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
  });

  it("allows authorized users to retrieve protected Commerce Evidence", async () => {
    const evidence = service();
    vi.mocked(evidence.listRecordsPage).mockResolvedValue({
      items: [record({ id: "order-record", type: "commerce.order.created" })],
      nextCursor: null,
    });
    const app = createTestApp(evidence, {
      permissionsByRecordType: { "commerce.order.created": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
      permissionsBySubjectType: { "commerce.order": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
    });

    const response = await app.request("/evidence/records?type=commerce.order.created", {
      headers: { "x-order-view": "allowed" },
    });
    expect(response.status).toBe(200);
    expect(evidence.listRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "commerce.order.created",
        excludeSubjectTypes: [],
      }),
      { limit: 50, position: null },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { items: [{ id: "order-record" }], nextCursor: null },
    });
  });

  it("returns a cursor page for audit and passes permission-derived subject exclusions", async () => {
    const evidence = service();
    vi.mocked(evidence.listAuditPage).mockResolvedValue({
      items: [auditEvent()],
      nextCursor: "next-audit",
    });
    const app = createTestApp(evidence, {
      permissionsBySubjectType: { "commerce.order": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW },
    });

    const response = await app.request("/evidence/audit?subjectId=note-1&limit=5");
    expect(response.status).toBe(200);
    expect(evidence.listAuditPage).toHaveBeenCalledWith(
      "org-test",
      { subjectId: "note-1", excludeSubjectTypes: ["commerce.order"] },
      { limit: 5, position: null },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { items: [{ id: "audit-1" }], nextCursor: "next-audit" },
    });
  });
});
