import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type {
  AssetDTO,
  DocumentService,
  DocumentStorage,
} from "../../../../kernel/documents/ports";
import { orgMiddleware } from "../../../../platform/org";
import { installTestJwks, signTestToken } from "../../../auth/testing/test-tokens";
import { isAssetReadGrant } from "../../assets/access";
import type { AssetBinaryStorage } from "../../assets/binary";
import { createDocumentsRoutes } from "../api";

vi.mock("../../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

const ORG = "org-1";
const DIGEST = "c".repeat(64);
const KEY = `assets/v1/${ORG}/${DIGEST}/original`;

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

function draftAsset(): AssetDTO {
  return {
    id: "asset-1",
    orgId: ORG,
    type: "asset",
    key: "asset-1",
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment: "live",
    snapshotId: null,
    status: "draft",
    baseVersion: null,
    data: {},
    meta: {},
    collectionId: null,
    createdAt: new Date("2026-12-04T10:00:00.000Z"),
    updatedAt: new Date("2026-12-04T10:00:00.000Z"),
  };
}

const mockAssetBinary: AssetBinaryStorage = {
  put: vi.fn(async () => ({ key: KEY, digest: DIGEST })),
  signedUrl: vi.fn(
    (key: string) => `https://s3.test/private/${key}?X-Amz-Signature=deadbeef&X-Amz-Expires=300`,
  ),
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
  } as unknown as AuthorizationPort;
}

/**
 * The route's own projection: the fake `get` records the grant it was handed and answers with a projected row
 * — a signed URL when a grant is present, no URL when it is not. That mirrors the real service, so the test can
 * assert both halves: the 401 happens *before* any mint, and the 200 carries a signed URL.
 */
function testApp() {
  const assets = {
    get: vi.fn(async (_orgId: string, _id: string, grant?: unknown) => {
      const asset = draftAsset();
      return {
        ...asset,
        data: grant
          ? {
              variants: {
                original: {
                  url: mockAssetBinary.signedUrl(KEY, grant as never, 300),
                  width: null,
                  height: null,
                },
              },
            }
          : {},
      };
    }),
    list: vi.fn(async () => []),
    publish: vi.fn(async () => ({ ...draftAsset(), status: "published" as const })),
  };
  const service = { assets } as unknown as DocumentService;
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/documents",
    createDocumentsRoutes(service, {} as DocumentStorage, mockAssetBinary, mockAuthorization()),
  );
  return { app, assets };
}

describe("asset read routes mint only after a permission check", () => {
  beforeEach(() => {
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
    vi.stubEnv("ASSET_PUBLIC_BASE_URL", "https://cdn.test");
    vi.clearAllMocks();
  });

  it("answers 401 without a token and never asks the service to mint", async () => {
    const { app, assets } = testApp();
    const res = await app.request("/api/documents/assets/asset-1", {
      headers: { "x-org-id": ORG },
    });
    expect(res.status).toBe(401);
    expect(assets.get).not.toHaveBeenCalled();
    expect(mockAssetBinary.signedUrl).not.toHaveBeenCalled();
  });

  it("mints a signed URL for an editor and hands the service a registered grant", async () => {
    const { app, assets } = testApp();
    const res = await app.request("/api/documents/assets/asset-1", {
      headers: { "x-org-id": ORG, Authorization: `Bearer ${editorToken()}` },
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      data: { data: { variants?: Record<string, { url: string }> } };
    };
    expect(body.data.data.variants?.original?.url).toContain("X-Amz-Signature=");

    const grant = assets.get.mock.calls[0]?.[2];
    expect(isAssetReadGrant(grant)).toBe(true);
    expect(mockAssetBinary.signedUrl).toHaveBeenCalledTimes(1);
  });

  it("also guards the asset list route", async () => {
    const { app } = testApp();
    const denied = await app.request("/api/documents/assets", { headers: { "x-org-id": ORG } });
    expect(denied.status).toBe(401);

    const allowed = await app.request("/api/documents/assets", {
      headers: { "x-org-id": ORG, Authorization: `Bearer ${editorToken()}` },
    });
    expect(allowed.status).toBe(200);
  });

  it("keeps publication behind content:publish", async () => {
    const { app, assets } = testApp();
    const asEditor = await app.request("/api/documents/assets/asset-1/publish", {
      method: "PUT",
      headers: { "x-org-id": ORG, Authorization: `Bearer ${editorToken()}` },
    });
    expect(asEditor.status).toBe(403);
    expect(assets.publish).not.toHaveBeenCalled();

    const asAdmin = await app.request("/api/documents/assets/asset-1/publish", {
      method: "PUT",
      headers: { "x-org-id": ORG, Authorization: `Bearer ${adminToken()}` },
    });
    expect(asAdmin.status).toBe(200);
    expect(assets.publish).toHaveBeenCalledTimes(1);
  });
});
