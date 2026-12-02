import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerSnapshotRoutes } from "./snapshots";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../../kernel/auth/http/guards", () => ({
  requireActorPermission: requireActorMock,
}));

function storage() {
  return {
    createSnapshot: vi.fn(async () => ({
      id: "snap-1",
      orgId: "org-1",
      label: "Launch",
      state: "open",
      createdBy: "admin-1",
      createdAt: new Date(),
      promotedAt: null,
    })),
    getSnapshot: vi.fn(async () => ({
      id: "snap-1",
      orgId: "org-1",
      label: "Launch",
      state: "open",
      createdBy: "admin-1",
      createdAt: new Date(),
      promotedAt: null,
    })),
    listSnapshots: vi.fn(async () => []),
    publishToPreview: vi.fn(async () => ({ published: 2 })),
    promoteSnapshot: vi.fn(async () => ({ promoted: 2 })),
  };
}

function app(store: ReturnType<typeof storage>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerSnapshotRoutes(routes, {
    storage: store as never,
    service: {} as never,
    authorization: {} as never,
  });
  return routes;
}

describe("preview snapshot routes", () => {
  beforeEach(() => {
    requireActorMock.mockReset();
    requireActorMock.mockResolvedValue({ type: "human", userId: "admin-1" });
  });

  it("creates a labelled snapshot with the authenticated actor", async () => {
    const store = storage();
    const response = await app(store).request("/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Launch" }),
    });

    expect(response.status).toBe(201);
    expect(store.createSnapshot).toHaveBeenCalledWith("org-1", "Launch", "admin-1");
  });

  it("rejects an empty label", async () => {
    const store = storage();
    const response = await app(store).request("/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "   " }),
    });

    expect(response.status).toBe(400);
    expect(store.createSnapshot).not.toHaveBeenCalled();
  });

  it("publishes a document set into preview and promotes it", async () => {
    const store = storage();
    const published = await app(store).request("/snapshots/snap-1/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentIds: ["doc-1", "doc-2"] }),
    });
    expect(published.status).toBe(200);
    expect(store.publishToPreview).toHaveBeenCalledWith("org-1", "snap-1", ["doc-1", "doc-2"]);

    const promoted = await app(store).request("/snapshots/snap-1/promote", { method: "POST" });
    expect(promoted.status).toBe(200);
    expect(store.promoteSnapshot).toHaveBeenCalledWith("org-1", "snap-1");
  });

  it("rejects a publish with no documents and a promote of a missing snapshot", async () => {
    const store = storage();
    const empty = await app(store).request("/snapshots/snap-1/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentIds: [] }),
    });
    expect(empty.status).toBe(400);

    store.getSnapshot.mockResolvedValueOnce(null);
    const missing = await app(store).request("/snapshots/snap-1/promote", { method: "POST" });
    expect(missing.status).toBe(404);
    expect(store.promoteSnapshot).not.toHaveBeenCalled();
  });

  it("propagates a denied permission without touching storage", async () => {
    requireActorMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    const store = storage();
    const response = await app(store).request("/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Launch" }),
    });

    expect(response.status).toBe(403);
    expect(store.createSnapshot).not.toHaveBeenCalled();
  });
});
