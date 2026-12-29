import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { USER_ID_KEY } from "../../../../platform/org";
import { registerDocumentOpsRoutes } from "./document-ops";

const { requireActorMock, denyWriteMock } = vi.hoisted(() => ({
  requireActorMock: vi.fn(),
  denyWriteMock: vi.fn(async () => null),
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: requireActorMock,
}));

vi.mock("./document-write-guard", () => ({
  denyUnlessDocumentWrite: denyWriteMock,
}));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

const OPS = [1, 2, 3].map((serverVersion) => ({
  id: `op-${serverVersion}`,
  orgId: "org-1",
  documentId: "doc-1",
  serverVersion,
  operation: "update",
  actorType: "human",
  actorId: "editor-1",
  onBehalfOf: null,
  taskId: null,
  clientId: null,
  clientSeq: null,
  payload: null,
  documentRevision: 1,
  sourceRevision: null,
  changes: [],
  createdAt: new Date("2026-12-09T00:00:00.000Z"),
}));

const DOCUMENT = {
  id: "doc-1",
  orgId: "org-1",
  type: "layout",
  key: "home",
  version: 1,
  revision: 2,
  schemaVersion: 1,
  segment: "default",
  environment: "live",
  snapshotId: null,
  status: "draft",
  baseVersion: null,
  data: {},
  meta: {},
  collectionId: null,
  createdAt: new Date("2026-12-09T00:00:00.000Z"),
  updatedAt: new Date("2026-12-10T00:00:00.000Z"),
};

function app(ops = OPS, documentType = "layout") {
  const storage = {
    findDocumentById: vi.fn(async () => ({ ...DOCUMENT, type: documentType })),
    listDocumentOps: vi.fn(
      async (input: {
        fromVersion?: number;
        cursorVersion?: number;
        order?: "asc" | "desc";
        limit?: number;
      }) =>
        [...ops]
          .sort((a, b) =>
            input.order === "desc"
              ? b.serverVersion - a.serverVersion
              : a.serverVersion - b.serverVersion,
          )
          .filter(
            (op) =>
              (input.fromVersion === undefined || op.serverVersion >= input.fromVersion) &&
              (input.cursorVersion === undefined ||
                (input.order === "desc"
                  ? op.serverVersion < input.cursorVersion
                  : op.serverVersion > input.cursorVersion)),
          )
          .slice(0, input.limit ?? 50),
    ),
    getDocumentLifecycle: vi.fn(async () => ({
      owner: { type: "user", id: "editor-1" },
      archived: false,
      usage: { signal: "publication", windowDays: 90, count: 1, lastUsedAt: new Date() },
      stale: { isStale: false, reasons: [] },
    })),
    changeDocumentOwner: vi.fn(async () => {}),
    unarchiveDocument: vi.fn(async () => ({ ...DOCUMENT, type: documentType })),
  };
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set(USER_ID_KEY, "editor-1");
    await next();
  });
  registerDocumentOpsRoutes(routes, {
    storage: storage as never,
    authorization: {} as never,
    cursorCodec: TEST_CURSOR_CODEC,
  } as never);
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return { routes, storage };
}

beforeEach(() => {
  requireActorMock.mockReset();
  requireActorMock.mockResolvedValue({ type: "human", userId: "editor-1" });
  denyWriteMock.mockClear();
});

async function getPage(routes: Hono, query: string) {
  const response = await routes.request(`/document/doc-1/ops${query ? `?${query}` : ""}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    data: {
      documentId: string;
      items: Array<{ serverVersion: number }>;
      nextCursor: string | null;
    };
  };
  expect(Object.keys(body.data).sort()).toEqual(["documentId", "items", "nextCursor"]);
  return body.data;
}

describe("GET /document/:id/ops cursor pages", () => {
  it("hides the privileged audit stream of reserved platform-admin documents", async () => {
    const { routes, storage } = app(OPS, "admin_route");
    const response = await routes.request("/document/doc-1/ops");
    expect(response.status).toBe(404);
    expect(storage.listDocumentOps).not.toHaveBeenCalled();
    expect(denyWriteMock).not.toHaveBeenCalled();
  });

  it("walks serverVersion ascending, keeps the from_version filter and continues when limit changes", async () => {
    const { routes } = app();
    const first = await getPage(routes, "limit=1");
    expect(first.documentId).toBe("doc-1");
    expect(first.items.map((op) => op.serverVersion)).toEqual([1]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const rest = await getPage(routes, `limit=5&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(rest.items.map((op) => op.serverVersion)).toEqual([2, 3]);
    expect(rest.nextCursor).toBeNull();

    const filtered = await getPage(routes, "from_version=2&limit=1");
    expect(filtered.items.map((op) => op.serverVersion)).toEqual([2]);
    expect(filtered.nextCursor).toEqual(expect.any(String));
    const filteredRest = await getPage(
      routes,
      `from_version=2&limit=2&cursor=${encodeURIComponent(filtered.nextCursor!)}`,
    );
    expect(filteredRest.items.map((op) => op.serverVersion)).toEqual([3]);
    expect(filteredRest.nextCursor).toBeNull();
  });

  it("binds the cursor to from_version and kind, and rejects invalid page inputs", async () => {
    const { routes } = app();
    const first = await getPage(routes, "limit=1");
    const wrongFilter = await routes.request(
      `/document/doc-1/ops?from_version=1&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    expect(wrongFilter.status).toBe(400);
    expect(await wrongFilter.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_query" },
    });

    const wrongKind = TEST_CURSOR_CODEC.encode({
      kind: "documents.snapshots",
      fingerprint: "0".repeat(64),
      position: [1],
    });
    const kindResponse = await routes.request(
      `/document/doc-1/ops?cursor=${encodeURIComponent(wrongKind)}`,
    );
    expect(kindResponse.status).toBe(400);
    expect(await kindResponse.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_kind" },
    });

    for (const query of [
      "limit=0",
      "limit=1.5",
      "offset=1",
      "cursor=not-a-token",
      "from_version=-1",
    ]) {
      expect((await routes.request(`/document/doc-1/ops?${query}`)).status, query).toBe(400);
    }
  });

  it("passes the common history filters to the document op read", async () => {
    const { routes, storage } = app();
    const response = await routes.request(
      "/document/doc-1/ops?from=2026-12-01&to=2026-12-02&actor=editor-1&action=update&changedField=title",
    );
    expect(response.status).toBe(200);
    expect(storage.listDocumentOps).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "editor-1",
        action: "update",
        changedField: "title",
        from: expect.any(Date),
        to: expect.any(Date),
      }),
    );
  });

  it("pages newest-first history with order=desc and keeps replay cursors separate", async () => {
    const { routes } = app();
    const first = await getPage(routes, "order=desc&limit=2");
    expect(first.items.map((op) => op.serverVersion)).toEqual([3, 2]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const rest = await getPage(
      routes,
      `order=desc&limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    expect(rest.items.map((op) => op.serverVersion)).toEqual([1]);
    expect(rest.nextCursor).toBeNull();

    const asc = await getPage(routes, "limit=2");
    const mixed = await routes.request(
      `/document/doc-1/ops?order=desc&limit=2&cursor=${encodeURIComponent(asc.nextCursor!)}`,
    );
    expect(mixed.status).toBe(400);
    expect(await mixed.json()).toMatchObject({ code: "INVALID_CURSOR" });
  });
});

describe("document trust routes", () => {
  it("returns owner, usage and stale lifecycle data", async () => {
    const { routes } = app();
    const response = await routes.request("/document/doc-1/lifecycle");
    const body = (await response.json()) as {
      data: { owner: { id: string }; usage: { count: number } };
    };
    expect(response.status).toBe(200);
    expect(body.data.owner.id).toBe("editor-1");
    expect(body.data.usage.count).toBe(1);
  });

  it("unarchives to draft with a recorded actor and no serving side effect", async () => {
    const { routes, storage } = app();
    const response = await routes.request("/document/doc-1/unarchive", { method: "POST" });
    expect(response.status).toBe(200);
    expect(storage.unarchiveDocument).toHaveBeenCalledWith(
      "org-1",
      "doc-1",
      expect.objectContaining({
        operation: "unarchive",
        audit: expect.objectContaining({ actorType: "human", actorId: "editor-1" }),
        payload: { opType: "lifecycle", action: "unarchive" },
      }),
    );
  });

  it("unarchives an authored content entry whose type is not a platform document type", async () => {
    const { routes } = app(OPS, "product");
    const response = await routes.request("/document/doc-1/unarchive", { method: "POST" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { type: string; status: string } };
    expect(body.data).toMatchObject({ type: "product", status: "draft" });
  });

  it("assigns owner from the signed-in user and records the owner diff", async () => {
    const { routes, storage } = app();
    const response = await routes.request("/document/doc-1/owner", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(storage.changeDocumentOwner).toHaveBeenCalledWith(
      "org-1",
      "doc-1",
      { type: "user", id: "editor-1" },
      expect.objectContaining({
        operation: "owner_changed",
        payload: expect.objectContaining({
          opType: "metadata",
          action: "owner_changed",
          changes: [
            {
              field: "owner",
              before: { type: "user", id: "editor-1" },
              after: { type: "user", id: "editor-1" },
            },
          ],
        }),
      }),
    );
  });
});
