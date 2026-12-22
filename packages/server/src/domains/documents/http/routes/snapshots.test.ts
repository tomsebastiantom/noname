import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerSnapshotRoutes } from "./snapshots";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../../kernel/auth/http/guards", () => ({
  requireActorPermission: requireActorMock,
}));

const SNAPSHOT = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";

function storage() {
  return {
    createSnapshot: vi.fn(async () => ({
      id: SNAPSHOT,
      orgId: "org-1",
      label: "Launch",
      state: "open",
      createdBy: "admin-1",
      createdAt: new Date(),
      promotedAt: null,
    })),
    getSnapshot: vi.fn(async () => ({
      id: SNAPSHOT,
      orgId: "org-1",
      label: "Launch",
      state: "open",
      createdBy: "admin-1",
      createdAt: new Date(),
      promotedAt: null,
    })),
    listSnapshots: vi.fn(async () => []),
    findDocumentsByIds: vi.fn(async () => []),
    listSnapshotDocuments: vi.fn(async () => []),
    publishToPreview: vi.fn(async () => ({ published: 2 })),
    promoteSnapshot: vi.fn(async () => ({ promoted: 2 })),
  };
}

/** The decision trace as the promote route consumes it: only the blockers and `allowed` matter. */
function trace(blockers: Array<{ code: string; message: string }> = []) {
  return {
    trace: vi.fn(async () => ({ promotion: { allowed: blockers.length === 0, blockers } })),
    audit: vi.fn(async () => undefined),
  };
}

function app(store: ReturnType<typeof storage>, preview = trace()) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerSnapshotRoutes(routes, {
    storage: store as never,
    service: {} as never,
    authorization: {} as never,
    preview: preview as never,
  });
  routes.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "Internal" }, 500));
  return { routes, preview };
}

describe("preview snapshot routes", () => {
  beforeEach(() => {
    requireActorMock.mockReset();
    requireActorMock.mockResolvedValue({ type: "human", userId: "admin-1" });
  });

  it("creates a labelled snapshot with the authenticated actor", async () => {
    const store = storage();
    const response = await app(store).routes.request("/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Launch" }),
    });

    expect(response.status).toBe(201);
    expect(store.createSnapshot).toHaveBeenCalledWith("org-1", "Launch", "admin-1");
  });

  it("rejects an empty label", async () => {
    const store = storage();
    const response = await app(store).routes.request("/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "   " }),
    });

    expect(response.status).toBe(400);
    expect(store.createSnapshot).not.toHaveBeenCalled();
  });

  it("publishes a document set into preview", async () => {
    const store = storage();
    const published = await app(store).routes.request(`/snapshots/${SNAPSHOT}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentIds: ["doc-1", "doc-2"] }),
    });
    expect(published.status).toBe(200);
    expect(store.publishToPreview).toHaveBeenCalledWith("org-1", SNAPSHOT, ["doc-1", "doc-2"]);
  });

  it("refuses to publish reserved platform-admin documents into a preview snapshot", async () => {
    const store = storage();
    store.findDocumentsByIds.mockResolvedValue([{ id: "admin-1", type: "admin_panel" }] as never);
    const response = await app(store).routes.request(`/snapshots/${SNAPSHOT}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentIds: ["admin-1"] }),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("ADMIN_REGISTRY_RESERVED");
    expect(store.publishToPreview).not.toHaveBeenCalled();
  });

  it("refuses to promote a snapshot that contains a reserved platform-admin document", async () => {
    const store = storage();
    store.listSnapshotDocuments.mockResolvedValue([
      { id: "admin-1", type: "admin_route" },
    ] as never);
    const { routes, preview } = app(store);
    const response = await routes.request(`/snapshots/${SNAPSHOT}/promote`, { method: "POST" });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("ADMIN_REGISTRY_RESERVED");
    expect(store.promoteSnapshot).not.toHaveBeenCalled();
    expect(preview.audit).not.toHaveBeenCalled();
  });

  it("promotes a changeset whose trace has no blocker, and audits the actor", async () => {
    const store = storage();
    const { routes, preview } = app(store);
    const promoted = await routes.request(`/snapshots/${SNAPSHOT}/promote`, { method: "POST" });

    expect(promoted.status).toBe(200);
    expect(store.promoteSnapshot).toHaveBeenCalledWith("org-1", SNAPSHOT);
    expect(preview.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "preview.changeset.promoted",
        actorId: "admin-1",
        subjectType: "content_snapshot",
        subjectId: SNAPSHOT,
        metadata: { promoted: 2, blockersAcknowledged: [] },
      }),
    );
  });

  it("refuses a stale approval, and a change request, with one guard (409)", async () => {
    for (const blocker of [
      { code: "stale_approval", message: "The changeset was republished after it was approved." },
      {
        code: "changes_requested",
        message: "The reviewer asked for changes; promoting now would ignore that decision.",
      },
    ]) {
      const store = storage();
      const { routes, preview } = app(store, trace([blocker]));
      const response = await routes.request(`/snapshots/${SNAPSHOT}/promote`, { method: "POST" });
      expect(response.status).toBe(409);
      const body = (await response.json()) as { error: string; code: string };
      expect(body.error).toBe(blocker.message);
      expect(store.promoteSnapshot).not.toHaveBeenCalled();
      expect(preview.audit).not.toHaveBeenCalled();
    }
  });

  it("promotes past a blocker only with the single acknowledgement flag, and records it", async () => {
    const store = storage();
    const { routes, preview } = app(store, trace([{ code: "stale_approval", message: "Stale." }]));
    const denied = await routes.request(`/snapshots/${SNAPSHOT}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acknowledge: false }),
    });
    expect(denied.status).toBe(409);

    const accepted = await routes.request(`/snapshots/${SNAPSHOT}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acknowledge: true }),
    });
    expect(accepted.status).toBe(200);
    expect(preview.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { promoted: 2, blockersAcknowledged: ["stale_approval"] },
      }),
    );
  });

  it("refuses to promote with no guard mounted, and 404s a changeset the trace does not know", async () => {
    const store = storage();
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
    const unmounted = await routes.request(`/snapshots/${SNAPSHOT}/promote`, { method: "POST" });
    expect(unmounted.status).toBe(503);
    expect(store.promoteSnapshot).not.toHaveBeenCalled();

    const unknown = trace();
    unknown.trace.mockResolvedValue(null);
    const withUnknown = app(storage(), unknown);
    const missing = await withUnknown.routes.request(`/snapshots/${SNAPSHOT}/promote`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);
  });

  it("never lets the acknowledgement bypass a closed changeset or an unverifiable revision", async () => {
    // `acknowledge: true` over a closed changeset used to reach `promoteSnapshot`, which throws
    // "Snapshot is not open" — a 500 for a state the trace had already reported as a refusal.
    for (const blocker of [
      {
        code: "changeset_closed",
        message: "This changeset is promoted; it cannot be promoted again.",
      },
      {
        code: "fingerprint_truncated",
        message:
          "This changeset is larger than the revision cap, so its approval cannot be verified.",
      },
    ]) {
      const store = storage();
      const { routes, preview } = app(store, trace([blocker]));
      const response = await routes.request(`/snapshots/${SNAPSHOT}/promote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ acknowledge: true }),
      });
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toBe(blocker.message);
      expect(store.promoteSnapshot).not.toHaveBeenCalled();
      expect(preview.audit).not.toHaveBeenCalled();
    }
  });

  it("rejects a malformed acknowledgement body", async () => {
    const store = storage();
    const response = await app(store).routes.request(`/snapshots/${SNAPSHOT}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acknowledge: "yes" }),
    });
    expect(response.status).toBe(400);
    expect(store.promoteSnapshot).not.toHaveBeenCalled();
  });

  it("rejects a publish with no documents and a promote of a missing snapshot", async () => {
    const store = storage();
    const empty = await app(store).routes.request(`/snapshots/${SNAPSHOT}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentIds: [] }),
    });
    expect(empty.status).toBe(400);

    store.getSnapshot.mockResolvedValueOnce(null);
    const missing = await app(store).routes.request(`/snapshots/${SNAPSHOT}/promote`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);
    expect(store.promoteSnapshot).not.toHaveBeenCalled();
  });

  it("propagates a denied permission without touching storage", async () => {
    requireActorMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    const store = storage();
    const response = await app(store).routes.request("/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Launch" }),
    });

    expect(response.status).toBe(403);
    expect(store.createSnapshot).not.toHaveBeenCalled();
  });
});
