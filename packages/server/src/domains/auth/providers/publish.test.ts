import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { AUTH_PROVIDER_CONTENT_TYPE } from "../../documents/contracts";

const { upsertZitadelIdpMock } = vi.hoisted(() => ({
  upsertZitadelIdpMock: vi.fn(async () => "zitadel-idp-1"),
}));

vi.mock("../../../kernel/auth/zitadel/management", () => ({
  upsertZitadelIdp: upsertZitadelIdpMock,
}));

const { publishAuthProviderSideEffect } = await import("./publish");

const ROW_DATA = {
  name: "Okta Workforce",
  provider_key: "okta",
  client_id: "cid",
  secretRef: "auth_provider/okta",
  authorization_endpoint: "https://example.com/auth",
  token_endpoint: "https://example.com/token",
  user_endpoint: "https://example.com/userinfo",
  scopes: "openid, email",
  enabled: true,
};

function deps() {
  const upsert = vi.fn(async (_orgId: string, patch: Record<string, unknown>) => patch);
  return {
    upsert,
    deps: {
      tenantSettings: {
        get: vi.fn(async () => ({
          id: "ts-1",
          orgId: "org-1",
          slug: "yogastore",
          // Unconfigured tenant: an incorrect echo of these fields would persist a synthesized default.
          locales: [],
          defaultLocale: null,
          seo: {},
          integrations: {},
          auth: {},
        })),
        upsert,
      } as unknown as TenantSettingsService,
      storage: {
        findDocumentById: vi.fn(async () => ({
          id: "doc-1",
          orgId: "org-1",
          type: AUTH_PROVIDER_CONTENT_TYPE,
          data: ROW_DATA,
        })),
      },
      secretStore: {
        getOrgSecret: vi.fn(async () => ({ client_secret: "stored-secret" })),
      },
    },
  };
}

describe("auth provider publish side effect", () => {
  beforeEach(() => {
    upsertZitadelIdpMock.mockClear();
  });

  it("stores the ZITADEL IdP id without echoing locale fields or slug", async () => {
    const { deps: d, upsert } = deps();

    await publishAuthProviderSideEffect(d, "org-1", "doc-1");

    expect(upsertZitadelIdpMock).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledTimes(1);
    const written = upsert.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(written.auth).toMatchObject({ idpIds: { "custom:okta": "zitadel-idp-1" } });
    // The write owns auth only; locale/default/slug belong to their own services and are preserved by
    // the store when omitted.
    expect(written).not.toHaveProperty("locales");
    expect(written).not.toHaveProperty("defaultLocale");
    expect(written).not.toHaveProperty("slug");
  });
});
