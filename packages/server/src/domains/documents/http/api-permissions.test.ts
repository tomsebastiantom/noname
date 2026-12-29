import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../kernel/documents/ports";
import { orgMiddleware } from "../../../platform/org";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import type { AssetBinaryStorage } from "../assets/binary";
import { createDocumentsRoutes } from "./api";

vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

function editorToken(): string {
  return signTestToken({
    sub: "user-editor",
    [zitadelProjectRolesClaimKey("proj-123")]: { editor: { "org-1": "Tenant One" } },
  });
}

function adminToken(): string {
  return signTestToken({
    sub: "user-admin",
    [zitadelProjectRolesClaimKey("proj-123")]: { admin: { "org-1": "Tenant One" } },
  });
}

const mockAssetBinary: AssetBinaryStorage = {
  // EXT-02: a write answers with a content-addressed key, never a URL.
  put: vi.fn(async () => ({
    key: `assets/v1/org-1/${"a".repeat(64)}/original`,
    digest: "a".repeat(64),
  })),
  signedUrl: vi.fn(() => "https://s3.test/private?sig=test"),
  deliveryUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
  promote: vi.fn(async () => undefined),
};

function mockStorage(): DocumentStorage {
  return {
    findDocumentById: vi.fn(async (_orgId: string, id: string) => ({
      id,
      orgId: "org-1",
      type: "layout",
      environment: "live",
      snapshotId: null,
      key: "home",
      version: 1,
      schemaVersion: 1,
      segment: "default",
      status: "draft" as const,
      baseVersion: null,
      data: {},
      meta: {},
      collectionId: "col-marketing",
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    findCollectionSlug: vi.fn(async () => "marketing"),
    listDocumentOps: vi.fn(async () => []),
  } as unknown as DocumentStorage;
}

function mockAuthorization(overrides: Partial<AuthorizationPort> = {}): AuthorizationPort {
  return {
    check: vi.fn(async () => true),
    grant: vi.fn(),
    revoke: vi.fn(),
    listDirectUserEditors: vi.fn(async () => []),
    listDirectUserPublishers: vi.fn(async () => []),
    listRelationTuples: vi.fn(async () => []),
    ...overrides,
  };
}

function testApp(authorization: AuthorizationPort) {
  const layout = {
    publish: vi.fn(async () => ({
      id: "layout-1",
      orgId: "org-1",
      type: "layout",
      key: "home",
      version: 1,
      schemaVersion: 1,
      segment: "default",
      environment: "live",
      snapshotId: null,
      status: "published",
      baseVersion: null,
      data: {},
      meta: {},
      collectionId: null,
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
      updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    })),
    update: vi.fn(async () => ({
      id: "layout-1",
      orgId: "org-1",
      type: "layout",
      key: "home",
      version: 1,
      schemaVersion: 1,
      segment: "default",
      environment: "live",
      snapshotId: null,
      status: "draft",
      baseVersion: null,
      data: { spec: {} },
      meta: {},
      collectionId: null,
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
      updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    })),
  };
  const content = {
    updateById: vi.fn(async () => ({ id: "entry-1" })),
    archive: vi.fn(async () => ({
      id: "entry-1",
      orgId: "org-1",
      type: "product",
      key: "entry-1",
      version: 1,
      revision: 2,
      schemaVersion: 1,
      segment: "default",
      environment: "live",
      snapshotId: null,
      status: "archived",
      baseVersion: null,
      data: {},
      meta: {},
      collectionId: null,
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
      updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    })),
    listEntriesPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    search: vi.fn(async () => []),
    findById: vi.fn(async () => null),
    resolve: vi.fn(async () => null),
  };
  const service = { layout, content } as unknown as DocumentService;
  const storage = mockStorage();
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/documents",
    createDocumentsRoutes(service, storage, mockAssetBinary, authorization),
  );
  return { app, layout, content, authorization, storage };
}

describe("documents API permission guards", () => {
  beforeEach(() => {
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
  });

  it("does not allow a publishable key to read the raw document list", async () => {
    const { app, content } = testApp(mockAuthorization());
    const publicRead = await app.request("/api/documents/product", {
      headers: { "x-org-id": "org-1", "x-publishable-key": "store-key" },
    });

    expect(publicRead.status).toBe(401);
    expect(content.listEntriesPage).not.toHaveBeenCalled();

    const staffRead = await app.request("/api/documents/product", {
      headers: { "x-org-id": "org-1", Authorization: `Bearer ${editorToken()}` },
    });
    expect(staffRead.status).toBe(200);
    expect(content.listEntriesPage).toHaveBeenCalledWith("org-1", "product", {
      limit: 50,
      cursor: null,
    });
  });

  it("returns 401 on layout publish without JWT", async () => {
    const { app } = testApp(mockAuthorization());
    const res = await app.request("/api/documents/layout/layout-1/publish", {
      method: "PUT",
      headers: { "x-org-id": "org-1" },
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 when editor publishes layout", async () => {
    const { app, layout } = testApp(mockAuthorization());
    const res = await app.request("/api/documents/layout/layout-1/publish", {
      method: "PUT",
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${editorToken()}`,
      },
    });
    expect(res.status).toBe(403);
    expect(layout.publish).not.toHaveBeenCalled();
  });

  it("allows admin to publish layout", async () => {
    const { app, layout } = testApp(mockAuthorization());
    const res = await app.request("/api/documents/layout/layout-1/publish", {
      method: "PUT",
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${adminToken()}`,
      },
    });
    expect(res.status).toBe(200);
    expect(layout.publish).toHaveBeenCalledWith("org-1", "layout-1", {
      actorId: "user-admin",
      actorType: "human",
      taskId: undefined,
    });
  });

  it("allows editor to update layout draft when Keto allows", async () => {
    const { app, layout } = testApp(mockAuthorization());
    const res = await app.request("/api/documents/layout/layout-1", {
      method: "PUT",
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${editorToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ spec: { root: "main", elements: {} } }),
    });
    expect(res.status).toBe(200);
    expect(layout.update).toHaveBeenCalled();
  });

  it("returns 403 when Keto denies document edit", async () => {
    const authorization = mockAuthorization({ check: vi.fn(async () => false) });
    const { app, layout } = testApp(authorization);
    const res = await app.request("/api/documents/layout/layout-1", {
      method: "PUT",
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${editorToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ spec: { root: "main", elements: {} } }),
    });
    expect(res.status).toBe(403);
    expect(layout.update).not.toHaveBeenCalled();
    expect(authorization.check).toHaveBeenCalledWith({
      subject: { type: "User", id: "user-editor" },
      permission: "edit",
      namespace: "Collection",
      objectId: "org-1:marketing",
    });
  });

  it("returns 403 when Keto denies content edit", async () => {
    const authorization = mockAuthorization({ check: vi.fn(async () => false) });
    const { app, content } = testApp(authorization);
    const res = await app.request("/api/documents/product/entry-1", {
      method: "PUT",
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${editorToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Updated", collectionId: "col-marketing" }),
    });
    expect(res.status).toBe(403);
    expect(content.updateById).not.toHaveBeenCalled();
  });

  it("lists document ops when editor has document access", async () => {
    const ops = [
      {
        id: "op-1",
        orgId: "org-1",
        documentId: "layout-1",
        serverVersion: 1,
        operation: "update",
        actorType: "human",
        actorId: "user-editor",
        onBehalfOf: null,
        taskId: null,
        clientId: null,
        clientSeq: null,
        payload: { opType: "patch_data", patch: [] },
        documentRevision: 1,
        sourceRevision: null,
        changes: [],
        createdAt: new Date("2026-08-06T12:00:00.000Z"),
      },
    ];
    const storage = mockStorage();
    vi.mocked(storage.listDocumentOps).mockResolvedValue(ops);
    const layout = {
      publish: vi.fn(async () => ({ id: "layout-1", status: "published" })),
      update: vi.fn(async () => ({ id: "layout-1", spec: {} })),
    };
    const service = { layout, content: { updateById: vi.fn() } } as unknown as DocumentService;
    const app = new Hono();
    app.use("*", orgMiddleware);
    app.route(
      "/api/documents",
      createDocumentsRoutes(service, storage, mockAssetBinary, mockAuthorization()),
    );

    const res = await app.request("/api/documents/document/layout-1/ops?from_version=1", {
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${editorToken()}`,
      },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { documentId: string; items: unknown[]; nextCursor: string | null };
    };
    expect(body.data.documentId).toBe("layout-1");
    expect(body.data.items).toHaveLength(1);
    expect(body.data.nextCursor).toBeNull();
    expect(storage.listDocumentOps).toHaveBeenCalledWith({
      orgId: "org-1",
      documentId: "layout-1",
      fromVersion: 1,
      limit: 51,
    });
  });

  it("archives content for an editor with document access and attributes the actor", async () => {
    const { app, content } = testApp(mockAuthorization());

    const res = await app.request("/api/documents/product/entry-1/archive", {
      method: "PUT",
      headers: {
        "x-org-id": "org-1",
        Authorization: `Bearer ${editorToken()}`,
      },
    });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { status: string } }).data.status).toBe("archived");
    expect(content.archive).toHaveBeenCalledWith(
      "org-1",
      "product",
      "entry-1",
      expect.objectContaining({ actorType: "human", actorId: "user-editor" }),
    );
  });

  it("refuses anonymous content archive without calling the service", async () => {
    const { app, content } = testApp(mockAuthorization());

    const res = await app.request("/api/documents/product/entry-1/archive", {
      method: "PUT",
      headers: { "x-org-id": "org-1" },
    });

    expect(res.status).toBe(401);
    expect(content.archive).not.toHaveBeenCalled();
  });
});
