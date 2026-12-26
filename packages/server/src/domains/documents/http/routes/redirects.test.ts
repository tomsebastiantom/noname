import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type { DocumentDTO } from "../../../../kernel/documents/ports";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { orgMiddleware } from "../../../../platform/org";
import { installTestJwks, signTestToken } from "../../../auth/testing/test-tokens";
import type { AssetBinaryStorage } from "../../assets/binary";
import { createDocumentsService } from "../../service";
import { memoryDocumentStorage } from "../../test-helpers";
import { contentValidator } from "../../validation/validator";
import { createDocumentsRoutes } from "../api";

vi.mock("../../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

/**
 * The redirect map's write path (F4 D7 / L44).
 *
 * This is the human half of "one rule set": the map is written through the **content service** (the same method the
 * agent's content applier calls on apply) and validated by the registered documents type rule, so the open-redirect
 * refusals are not a second implementation that only the agent sees.
 */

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
  put: vi.fn(async () => ({
    key: `assets/v1/org-1/${"a".repeat(64)}/original`,
    digest: "a".repeat(64),
  })),
  signedUrl: vi.fn(() => "https://s3.test/private?sig=test"),
  deliveryUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
  promote: vi.fn(async () => undefined),
};

function mockAuthorization(): AuthorizationPort {
  return {
    check: vi.fn(async () => true),
    grant: vi.fn(),
    revoke: vi.fn(),
    listDirectUserEditors: vi.fn(async () => []),
    listDirectUserPublishers: vi.fn(async () => []),
    listRelationTuples: vi.fn(async () => []),
  };
}

function testApp() {
  const { storage, rows, ops } = memoryDocumentStorage();
  const service = createDocumentsService(storage, contentValidator);
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "boom" }, 500));
  app.route(
    "/api/documents",
    createDocumentsRoutes(service, storage, mockAssetBinary, mockAuthorization()),
  );
  return { app, rows, ops, service };
}

const MAP = {
  rules: [
    { from: "/old-home/", to: "/", status: 301 },
    { from: "/old-about", to: "/about", status: 308 },
  ],
};

function put(app: Hono, path: string, token: string, body?: unknown) {
  return app.request(path, {
    method: "PUT",
    headers: {
      "x-org-id": "org-1",
      "content-type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("redirect map write path", () => {
  beforeEach(() => vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123"));

  it("creates the singleton map row under `main`, normalised and audited by the writer", async () => {
    const { app, rows, ops } = testApp();

    const res = await put(app, "/api/documents/redirect/main", editorToken(), MAP);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: DocumentDTO };
    expect(body.data.type).toBe("redirect");
    expect(body.data.key).toBe("main");
    expect(body.data.status).toBe("draft");
    // The stored map is the normalised one: the write path and the edge share one spelling of every path.
    expect(body.data.data).toEqual({
      rules: [
        { from: "/old-home", to: "/", status: 301, enabled: true },
        { from: "/old-about", to: "/about", status: 308, enabled: true },
      ],
    });
    expect(rows.size).toBe(1);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.operation).toBe("create");
    expect(ops[0]?.audit?.actorId).toBe("user-editor");
  });

  it("replaces the map on a re-save instead of creating a second map", async () => {
    const { app, rows, ops } = testApp();
    const first = await put(app, "/api/documents/redirect/main", editorToken(), MAP);

    const second = await put(app, "/api/documents/redirect/main", editorToken(), {
      rules: [{ from: "/old-home", to: "/home", status: 308 }],
    });

    expect(second.status).toBe(200);
    const body = (await second.json()) as { data: DocumentDTO };
    const firstBody = (await first.json()) as { data: DocumentDTO };
    expect(body.data.id).toBe(firstBody.data.id);
    expect(rows.size).toBe(1);
    expect(body.data.data).toEqual({
      rules: [{ from: "/old-home", to: "/home", status: 308, enabled: true }],
    });
    expect(ops.map((op) => op.operation)).toEqual(["create", "update"]);
  });

  it("refuses an open-redirect target with a 400, naming the rule", async () => {
    const { app, rows } = testApp();

    const res = await put(app, "/api/documents/redirect/main", editorToken(), {
      rules: [{ from: "/old-home", to: "https://evil.example/", status: 301 }],
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("open redirect");
    expect(rows.size).toBe(0);
  });

  it("refuses a localizable write: the map is paths, not per-locale text", async () => {
    const { app } = testApp();
    const res = await put(app, "/api/documents/redirect/main?locale=fr-CA", editorToken(), MAP);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("not localizable");
  });

  it("answers 404 for a key other than the singleton", async () => {
    const { app } = testApp();
    const res = await put(app, "/api/documents/redirect/other", editorToken(), MAP);
    expect(res.status).toBe(404);
  });

  it("publishes only with the publish permission, and audits the gate", async () => {
    const { app, ops } = testApp();
    await put(app, "/api/documents/redirect/main", editorToken(), MAP);

    const refused = await put(app, "/api/documents/redirect/main/publish", editorToken());
    expect(refused.status).toBe(403);

    const published = await put(app, "/api/documents/redirect/main/publish", adminToken());
    expect(published.status).toBe(200);
    const body = (await published.json()) as { data: DocumentDTO };
    expect(body.data.status).toBe("published");
    expect(ops.at(-1)?.operation).toBe("publish");
    expect(ops.at(-1)?.audit?.actorId).toBe("user-admin");
  });

  it("re-validates the stored map at the publish gate", async () => {
    const { app, rows } = testApp();
    await put(app, "/api/documents/redirect/main", editorToken(), MAP);
    // Simulate a row written before this gate existed: the stored target is an open redirect.
    const row = [...rows.values()][0] as DocumentDTO;
    rows.set(row.id, {
      ...row,
      data: { rules: [{ from: "/old", to: "//evil.example", status: 301, enabled: true }] },
    });

    const res = await put(app, "/api/documents/redirect/main/publish", adminToken());

    expect(res.status).toBe(400);
    expect(rows.get(row.id)?.status).toBe("draft");
  });

  it("reads the map back for the console", async () => {
    const { app } = testApp();
    await put(app, "/api/documents/redirect/main", editorToken(), MAP);

    const res = await app.request("/api/documents/redirect/main", {
      headers: { "x-org-id": "org-1", Authorization: `Bearer ${editorToken()}` },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: DocumentDTO };
    expect(body.data.key).toBe("main");
  });

  it("refuses to create a tenant content type named after the platform type", async () => {
    const { app } = testApp();
    const res = await app.request("/api/documents/content-types", {
      method: "POST",
      headers: {
        "x-org-id": "org-1",
        "content-type": "application/json",
        Authorization: `Bearer ${adminToken()}`,
      },
      body: JSON.stringify({ name: "redirect", schema: { fields: [] } }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("platform document type");
  });

  it("keeps the content permission the apply path needs", () => {
    // The human route and the agent applier must require the same key, or apply would be a privileged shortcut.
    expect(PERMISSIONS.CONTENT_DRAFT_WRITE).toBe("content:draft_write");
  });
});
