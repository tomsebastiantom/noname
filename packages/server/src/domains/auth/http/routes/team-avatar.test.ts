import { Hono } from "hono";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthTeamRoutes } from "./team";

/**
 * The avatar endpoints (L60, re-pointed at the local projection by H1).
 *
 * Driven for real — Hono, the real identity service, real re-encoding — with only the external seams faked: the token
 * guard, the projection store, ZITADEL's metadata write-through, the project-role read, the bucket adapter and the audit
 * sink. That is deliberate: the properties that matter here are the authority (staff-only upload, session target,
 * cross-tenant 404), the typed refusals, and the response shape/cache policy.
 *
 * The read half pins the H1 property: it resolves the local pointer and the tenant policy only. No ZITADEL metadata
 * read and no staff-roster read happen on an image request.
 */
const requireAuthenticatedUserMock = vi.fn();
const metadata = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  clear: vi.fn(),
  roles: vi.fn(),
}));

vi.mock("../../../../kernel/auth/http/guards", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/http/guards")>(
    "../../../../kernel/auth/http/guards",
  );
  return {
    ...actual,
    requireAuthenticatedUser: (c: never) => requireAuthenticatedUserMock(c),
  };
});

vi.mock("../../adapters/zitadel/users", async () => {
  const actual = await vi.importActual<typeof import("../../adapters/zitadel/users")>(
    "../../adapters/zitadel/users",
  );
  return {
    ...actual,
    readUserAvatar: (...args: unknown[]) => metadata.read(...args),
    writeUserAvatar: (...args: unknown[]) => metadata.write(...args),
    clearUserAvatar: (...args: unknown[]) => metadata.clear(...args),
  };
});

vi.mock("../../../../kernel/auth/zitadel/authorizations", async () => {
  const actual = await vi.importActual<
    typeof import("../../../../kernel/auth/zitadel/authorizations")
  >("../../../../kernel/auth/zitadel/authorizations");
  return {
    ...actual,
    teamRoleAssignments: (...args: unknown[]) => metadata.roles(...args),
  };
});

vi.mock("../../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectId: () => "proj-1",
  zitadelProjectIdOrNull: () => "proj-1",
}));

const { createIdentityService } = await import("../../identity-service");

const AVATAR_BYTES = Buffer.from("webp-avatar-bytes");
const CURRENT_AVATAR = { key: "avatars/v1/org-1/user-1/v1", version: "v1" };
const OLD_AVATAR = { key: "avatars/v1/org-1/user-1/old", version: "old" };

type Visibility = "team" | "public";

function makeApp(
  options: {
    visibility?: Visibility;
    audit?: boolean;
    rateLimited?: boolean;
    staffRoles?: string[];
    avatar?: typeof CURRENT_AVATAR | null;
    object?: { bytes: Buffer; contentType: string } | null;
    pointerFailure?: Error;
    userState?: string | null;
    userResolved?: boolean;
    /** Use a distinct store for the lock's transaction, so the upload's pointer write can be attributed to it. */
    separateLockStore?: boolean;
    /** Simulate a commit failure after the work callback returns. */
    commitFails?: boolean;
    /** Order log for the post-commit invariant. */
    eventLog?: string[];
  } = {},
) {
  let visibility: Visibility = options.visibility ?? "team";
  const staffRoles = new Map((options.staffRoles ?? ["user-1"]).map((id) => [id, "admin"]));
  let avatar = options.avatar ?? null;
  const userState = options.userState === undefined ? "USER_STATE_ACTIVE" : options.userState;

  metadata.read.mockImplementation(async () => {
    if (options.pointerFailure) throw options.pointerFailure;
    return avatar;
  });
  metadata.write.mockImplementation(async () => {
    options.eventLog?.push("mirror");
  });
  metadata.clear.mockResolvedValue(undefined);
  metadata.roles.mockImplementation(async () => new Map(staffRoles));

  /** The local projection: the authority for every avatar read. Org- and person-scoped, like the real table. */
  function createPointerStore() {
    return {
      get: vi.fn(async (_orgId: string, userId: string) => (userId === "user-1" ? avatar : null)),
      upsert: vi.fn(async (_orgId: string, userId: string, next: typeof CURRENT_AVATAR) => {
        if (userId === "user-1") avatar = next;
      }),
      insertIfAbsent: vi.fn(async (_orgId: string, userId: string, next: typeof CURRENT_AVATAR) => {
        if (userId !== "user-1" || avatar) return false;
        avatar = next;
        return true;
      }),
      delete: vi.fn(async (_orgId: string, userId: string) => {
        if (userId === "user-1") avatar = null;
      }),
      deleteByUser: vi.fn(async (userId: string) => {
        if (userId === "user-1") avatar = null;
      }),
    };
  }
  const pointers = createPointerStore();
  const txPointers = options.separateLockStore ? createPointerStore() : pointers;

  const storage = {
    put: vi.fn(async () => ({ key: CURRENT_AVATAR.key, version: CURRENT_AVATAR.version })),
    get: vi.fn(async () => (options.object === undefined ? null : options.object)),
    delete: vi.fn(async (key: string) => {
      options.eventLog?.push(`delete:${key}`);
    }),
    deleteAllForUser: vi.fn(async () => undefined),
  };
  const tenantSettings = {
    resolveStoreSlug: async (slug: string) => {
      if (slug === "yogastore") return "org-1";
      if (slug === "otherstore") return "org-2";
      return null;
    },
    get: vi.fn(async () => ({ auth: { avatarVisibility: visibility } })),
    getFresh: vi.fn(async () => ({ auth: { avatarVisibility: visibility } })),
    upsert: vi.fn(),
  };
  const getTeamUserState = vi.fn(async () => ({
    resolved: options.userResolved ?? true,
    state: userState,
  }));
  const identity = {
    ...createIdentityService({
      tenantSettings: tenantSettings as never,
      assets: {} as never,
      content: { findByType: vi.fn() },
      avatarPointers: pointers,
      avatarStorage: storage,
    }),
    // The upload route reads the caller's ZITADEL state under the org lock (H1); the real service calls the same read.
    getTeamUserState,
  };

  const audit = vi.fn(async () => undefined);
  const enqueueAudit = vi.fn(async () => undefined);
  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity,
    tenantSettings: tenantSettings as never,
    withOrgLock: async (_orgId, work) => {
      options.eventLog?.push("lock:begin");
      const value = await work({ avatarPointers: txPointers, enqueueAudit });
      options.eventLog?.push("lock:resolved");
      if (options.commitFails) throw new Error("commit failed");
      return value;
    },
    audit: options.audit === false ? undefined : audit,
    avatarUploadRateLimit: options.rateLimited ? async () => false : undefined,
  });

  return {
    routes,
    storage,
    pointers,
    txPointers,
    audit,
    enqueueAudit,
    setVisibility: (next: Visibility) => {
      visibility = next;
    },
  };
}

function fileUpload(
  bytes: Buffer,
  type: string,
  name = "avatar.png",
): { form: FormData; init: RequestInit } {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], name, { type }));
  return { form, init: { method: "POST", body: form } };
}

async function png(width = 64, height = 64): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 10, g: 0, b: 200 } },
  })
    .png()
    .toBuffer();
}

beforeEach(() => {
  requireAuthenticatedUserMock.mockReset().mockResolvedValue({
    userId: "user-1",
    userToken: "token",
    payload: { sub: "user-1", email: "me@example.com" },
  });
  metadata.read.mockReset();
  metadata.write.mockReset();
  metadata.clear.mockReset();
  metadata.roles.mockReset();
});

describe("POST /:orgId/me/avatar — upload", () => {
  it("stores a re-encoded avatar, points the local projection at it, audits the actor and answers the stable URL", async () => {
    const { routes, storage, pointers, audit, enqueueAudit } = makeApp();
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);
    const body = (await response.json()) as { data: { avatarUrl: string; version: string } };

    expect(response.status).toBe(201);
    expect(body.data.version).toBe("v1");
    expect(body.data.avatarUrl).toBe("/api/auth/yogastore/users/user-1/avatar?v=v1");
    // The bytes stored are the WebP the server produced, not the uploaded PNG.
    const put = storage.put.mock.calls[0]?.[0] as { bytes: Buffer; contentType: string };
    expect(put.contentType).toBe("image/webp");
    expect(put.bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
    expect(pointers.upsert).toHaveBeenCalledWith("org-1", "user-1", CURRENT_AVATAR);
    // ZITADEL metadata is a best-effort mirror, still written for portability.
    expect(metadata.write).toHaveBeenCalledWith("org-1", "user-1", CURRENT_AVATAR);
    expect(audit).toHaveBeenCalledWith({
      orgId: "org-1",
      action: "auth.user.avatar_updated",
      actorType: "user",
      subjectType: "user",
      actorId: "user-1",
      subjectId: "user-1",
      metadata: {
        targetEmail: "me@example.com",
        after: { avatarVersion: "v1" },
      },
      idempotencyKey: "avatar:updated:org-1:user-1:v1",
    });
    // The audit row is queued on the same transaction as the pointer, so a later evidence failure cannot lose it.
    expect(enqueueAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.avatar_updated",
        idempotencyKey: "avatar:updated:org-1:user-1:v1",
      }),
    );
  });

  it("does not fail an upload when the direct audit sink hiccups after the outbox committed", async () => {
    const { routes, audit, enqueueAudit } = makeApp();
    audit.mockRejectedValueOnce(new Error("evidence sink down"));
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(201);
    expect(enqueueAudit).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "avatar:updated:org-1:user-1:v1" }),
    );
  });

  it("finalizes after the lock resolves: mirror, then delete the old object (H1 round 4)", async () => {
    const eventLog: string[] = [];
    const { routes } = makeApp({ avatar: OLD_AVATAR, eventLog });
    const { init } = fileUpload(await png(), "image/png");

    expect((await routes.request("/yogastore/me/avatar", init)).status).toBe(201);

    // Committed order: pointer transaction resolves, then mirror, then the previous object goes away.
    expect(eventLog).toEqual(["lock:begin", "lock:resolved", "mirror", `delete:${OLD_AVATAR.key}`]);
  });

  it("a commit failure discards the new object and leaves the old bytes and mirror untouched (H1 round 4)", async () => {
    const { routes, storage } = makeApp({ avatar: OLD_AVATAR, commitFails: true });
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(500);
    // Only the uncommitted new object is removed; the old row still names bytes that are still there.
    expect(storage.delete).toHaveBeenCalledWith(CURRENT_AVATAR.key);
    expect(storage.delete).not.toHaveBeenCalledWith(OLD_AVATAR.key);
    expect(metadata.write).not.toHaveBeenCalled();
  });

  it("refuses a deactivated account with an unexpired token (H1 round 2)", async () => {
    const { routes, storage, pointers } = makeApp({ userState: "USER_STATE_INACTIVE" });
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);
    const body = (await response.json()) as { code: string };

    expect(response.status).toBe(403);
    expect(body.code).toBe("AVATAR_ACCOUNT_INACTIVE");
    expect(storage.put).not.toHaveBeenCalled();
    expect(pointers.upsert).not.toHaveBeenCalled();
  });

  it("answers 503, not a misleading 403, when the IdP omits the account state (H1 round 3)", async () => {
    const { routes, storage } = makeApp({ userState: null });
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);
    const body = (await response.json()) as { code: string };

    expect(response.status).toBe(503);
    expect(body.code).toBe("AVATAR_ACCOUNT_STATE_UNKNOWN");
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("writes the pointer through the lock's transaction-bound store, not a second pool connection", async () => {
    const { routes, pointers, txPointers } = makeApp({ separateLockStore: true });
    const { init } = fileUpload(await png(), "image/png");

    expect((await routes.request("/yogastore/me/avatar", init)).status).toBe(201);

    // The replace read and upsert both ran on the store the lock handed in; the pool-backed store was not touched.
    expect(txPointers.upsert).toHaveBeenCalledWith("org-1", "user-1", CURRENT_AVATAR);
    expect(pointers.upsert).not.toHaveBeenCalled();
    expect(txPointers.get).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("refuses a storefront customer with 403 and writes nothing", async () => {
    const { routes, storage, pointers } = makeApp({ staffRoles: [] });
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(403);
    expect(storage.put).not.toHaveBeenCalled();
    expect(pointers.upsert).not.toHaveBeenCalled();
    expect(metadata.write).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller with 401", async () => {
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    const { routes, storage } = makeApp();
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(401);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("refuses a caller acting for another org with 404", async () => {
    const { routes, storage } = makeApp();
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", {
      ...init,
      headers: { "x-test-org": "org-2" },
    });

    expect(response.status).toBe(404);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("refuses SVG with a typed 415 before storage", async () => {
    const { routes, storage } = makeApp();
    const { init } = fileUpload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      "image/svg+xml",
      "avatar.svg",
    );

    const response = await routes.request("/yogastore/me/avatar", init);
    const body = (await response.json()) as { error: string; code: string };

    expect(response.status).toBe(415);
    expect(body.code).toBe("AVATAR_UNSUPPORTED_TYPE");
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("refuses an upload over 5 MB with 413", async () => {
    const { routes, storage } = makeApp();
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 0xff);
    const { init } = fileUpload(oversized, "image/jpeg");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(413);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("refuses a GIF with 415", async () => {
    const { routes } = makeApp();
    const { init } = fileUpload(
      Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1"),
      "image/gif",
      "avatar.gif",
    );

    expect((await routes.request("/yogastore/me/avatar", init)).status).toBe(415);
  });

  it("refuses a declared-oversized body from Content-Length before reading it", async () => {
    const { routes, storage } = makeApp();

    const response = await routes.request("/yogastore/me/avatar", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=l60",
        // Claims ~6 MB while sending one byte: the point is that the header is refused before the body is parsed.
        "content-length": String(6 * 1024 * 1024),
      },
      body: "--l60--",
    });

    expect(response.status).toBe(413);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("caps a chunked upload at the byte limit without buffering the rest of the body", async () => {
    const { routes, storage } = makeApp();
    // A ~25 MB source that is pulled lazily: if the route buffered the body before checking, it would read all of it.
    const chunk = new Uint8Array(64 * 1024).fill(0x41);
    let produced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (produced >= 400) {
          controller.close();
          return;
        }
        produced += 1;
        controller.enqueue(chunk);
      },
    });
    const request = new Request("http://store.test/yogastore/me/avatar", {
      method: "POST",
      // No Content-Length: this is the shape a proxied upload arrives in (chunked).
      headers: { "content-type": "multipart/form-data; boundary=l60" },
      body,
      duplex: "half",
    } as unknown as RequestInit);

    const response = await routes.fetch(request);

    expect(response.status).toBe(413);
    expect(storage.put).not.toHaveBeenCalled();
    // 5 MB + 64 KB framing is about 81 chunks of 64 KB; a buffered body would have pulled all 400.
    expect(produced).toBeLessThan(120);
  });

  it("refuses a body with no file field", async () => {
    const { routes } = makeApp();
    const form = new FormData();
    form.append("other", "x");

    const response = await routes.request("/yogastore/me/avatar", {
      method: "POST",
      body: form,
    });

    expect(response.status).toBe(400);
  });

  it("rate-limits per person with 429 and writes nothing", async () => {
    const { routes, storage } = makeApp({ rateLimited: true });
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(429);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("refuses the write when no audit sink is configured", async () => {
    const { routes, storage } = makeApp({ audit: false });
    const { init } = fileUpload(await png(), "image/png");

    const response = await routes.request("/yogastore/me/avatar", init);

    expect(response.status).toBe(503);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("404s an unknown store", async () => {
    const { routes } = makeApp();
    const { init } = fileUpload(await png(), "image/png");

    expect((await routes.request("/unknown-store/me/avatar", init)).status).toBe(404);
  });
});

describe("DELETE /:orgId/me/avatar — remove", () => {
  it("clears the local pointer, sweeps every version, audits the removed version and answers 204", async () => {
    const { routes, storage, pointers, audit } = makeApp({ avatar: CURRENT_AVATAR });

    const response = await routes.request("/yogastore/me/avatar", { method: "DELETE" });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(pointers.delete).toHaveBeenCalledWith("org-1", "user-1");
    expect(metadata.clear).toHaveBeenCalledWith("org-1", "user-1");
    expect(storage.deleteAllForUser).toHaveBeenCalledWith("org-1", "user-1");
    expect(audit).toHaveBeenCalledWith({
      orgId: "org-1",
      action: "auth.user.avatar_removed",
      actorType: "user",
      subjectType: "user",
      actorId: "user-1",
      subjectId: "user-1",
      metadata: {
        targetEmail: "me@example.com",
        before: { avatarVersion: "v1" },
      },
      idempotencyKey: "avatar:removed:org-1:user-1:v1",
    });
  });

  it("is idempotent: no avatar is still a 204, and no audit row is invented", async () => {
    const { routes, audit, pointers } = makeApp({ avatar: null });

    const response = await routes.request("/yogastore/me/avatar", { method: "DELETE" });

    expect(response.status).toBe(204);
    expect(pointers.delete).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses a customer with 403", async () => {
    const { routes, storage } = makeApp({ staffRoles: [] });

    expect((await routes.request("/yogastore/me/avatar", { method: "DELETE" })).status).toBe(403);
    expect(storage.deleteAllForUser).not.toHaveBeenCalled();
  });
});

describe("GET /:orgId/users/:userId/avatar — team mode", () => {
  it("requires a session", async () => {
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    const { routes } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1");

    expect(response.status).toBe(401);
    // Even the refusal is private: a shared cache must not replay it.
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=300");
  });

  it("serves the current bytes from the local pointer with a private cache, an ETag and no object URL", async () => {
    const { routes, pointers } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1");

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(AVATAR_BYTES);
    expect(response.headers.get("Content-Type")).toBe("image/webp");
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=300");
    expect(response.headers.get("ETag")).toBe('"v1"');
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Location")).toBeNull();
    expect(pointers.get).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("does not read ZITADEL metadata or the staff roster on an image request (H1)", async () => {
    const { routes } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1");

    expect(response.status).toBe(200);
    // A profile-photo read no longer pays for media metadata or a project-authorization roster call.
    expect(metadata.read).not.toHaveBeenCalled();
    expect(metadata.roles).not.toHaveBeenCalled();
  });

  it("serves even when ZITADEL metadata would fail: the local projection is the authority", async () => {
    const { routes } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
      pointerFailure: new Error("ZITADEL metadata unavailable"),
    });

    expect((await routes.request("/yogastore/users/user-1/avatar?v=v1")).status).toBe(200);
  });

  it("answers 304 when the client already has this version", async () => {
    const { routes } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1", {
      headers: { "if-none-match": '"v1"' },
    });

    expect(response.status).toBe(304);
    expect(response.headers.get("ETag")).toBe('"v1"');
  });

  it("404s a stale version even though the avatar exists", async () => {
    const { routes } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v0");

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=300");
  });

  it("404s a caller acting for another org", async () => {
    const { routes } = makeApp({
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1", {
      headers: { "x-test-org": "org-2" },
    });

    expect(response.status).toBe(404);
  });

  it("serves a person whose staff role changed: the pointer row, not the roster, decides (H1)", async () => {
    // The row was written when they were staff; the route no longer re-derives a roster fact per image. A removed role
    // does not silently 404 a still-addressed photo, and an operator-level role change is not a storage event.
    const { routes } = makeApp({
      staffRoles: ["someone-else"],
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    expect((await routes.request("/yogastore/users/user-1/avatar?v=v1")).status).toBe(200);
  });

  it("404s a missing avatar", async () => {
    const { routes } = makeApp({ avatar: null });

    expect((await routes.request("/yogastore/users/user-1/avatar")).status).toBe(404);
  });
});

describe("GET /:orgId/users/:userId/avatar — public mode", () => {
  it("serves anonymously with a public cache when the tenant chose public", async () => {
    requireAuthenticatedUserMock.mockClear();
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    const { routes } = makeApp({
      visibility: "public",
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1");

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
    // "Public" is a route policy, not an auth promotion: the credential is consulted only to decide whether the
    // anonymous bucket applies; the read itself never requires it.
    expect(requireAuthenticatedUserMock).toHaveBeenCalled();
  });

  it("switching back to team makes the next anonymous read a 401", async () => {
    const { routes, setVisibility } = makeApp({
      visibility: "public",
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });
    expect((await routes.request("/yogastore/users/user-1/avatar")).status).toBe(200);

    setVisibility("team");
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );

    expect((await routes.request("/yogastore/users/user-1/avatar")).status).toBe(401);
  });

  it("still 404s a missing avatar without auth", async () => {
    const { routes } = makeApp({ visibility: "public", avatar: null });

    expect((await routes.request("/yogastore/users/user-1/avatar")).status).toBe(404);
  });

  it("404s another tenant's user because their pointer row does not exist in this org", async () => {
    requireAuthenticatedUserMock.mockClear();
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    // The fake store is org-scoped: only (org-1, user-1) exists.
    const { routes } = makeApp({
      visibility: "public",
      avatar: CURRENT_AVATAR,
      object: { bytes: AVATAR_BYTES, contentType: "image/webp" },
    });

    const response = await routes.request("/yogastore/users/stranger-from-org-2/avatar");

    expect(response.status).toBe(404);
    // Public mode is not an org bypass: the user still has to exist in this org. The credential check only decided
    // that this request had no same-org identity to exempt from the anonymous bucket.
    expect(requireAuthenticatedUserMock).toHaveBeenCalled();
  });
});
