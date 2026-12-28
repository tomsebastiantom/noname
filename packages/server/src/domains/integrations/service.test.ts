import { describe, expect, it, vi } from "vitest";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { defaultTenantSettings } from "../documents/services/tenant-defaults";
import type { SecretsService } from "../secrets/ports";
import type { IntegrationOAuthPort } from "./ports";
import { createIntegrationsService } from "./service";

function mockTenantSettings(integrations: Record<string, unknown> = {}): TenantSettingsService {
  const row = {
    id: "ts-1",
    orgId: "org-1",
    ...defaultTenantSettings(),
    integrations: integrations as never,
  };
  return {
    get: vi.fn(async () => row),
    upsert: vi.fn(async (_orgId, patch) => ({
      ...row,
      ...patch,
      integrations: patch.integrations ?? row.integrations,
    })),
    resolveStoreSlug: vi.fn(async () => "org-1"),
    findOrgIdByOAuthConnectionId: vi.fn(async () => "org-1"),
  };
}

function mockSecrets(overrides: Partial<SecretsService> = {}): SecretsService {
  return {
    resolveCommsCredentials: vi.fn(async () => null),
    putOrgSecret: vi.fn(),
    invalidateCommsCache: vi.fn(),
    hasOrgSecret: vi.fn(async () => false),
    getOrgSecret: vi.fn(async () => null),
    ...overrides,
  };
}

function mockOAuth(overrides: Partial<IntegrationOAuthPort> = {}): IntegrationOAuthPort {
  return {
    isConfigured: () => true,
    listIntegrations: vi.fn(async () => [
      {
        integrationId: "stripe",
        displayName: "Stripe",
        provider: "stripe",
      },
      {
        integrationId: "slack",
        displayName: "Slack",
        provider: "slack",
      },
    ]),
    createConnectSession: vi.fn(async () => ({
      token: "tok",
      connectLink: "http://localhost:3009/connect",
      expiresAt: new Date().toISOString(),
    })),
    verifyWebhook: vi.fn(() => true),
    triggerAction: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

describe("createIntegrationsService", () => {
  it("getOAuthConnections merges Nango catalog with stored pointers", async () => {
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings({
        nango: { stripe: { connectionId: "conn-stripe" } },
      }),
      oauth: mockOAuth(),
    });

    const result = await service.getOAuthConnections("org-1", { limit: 50, position: null });
    expect(result.oauthConfigured).toBe(true);
    expect(result.items).toEqual([
      {
        integrationId: "slack",
        displayName: "Slack",
        provider: "slack",
        connected: false,
      },
      {
        integrationId: "stripe",
        displayName: "Stripe",
        provider: "stripe",
        connected: true,
        connectionId: "conn-stripe",
      },
    ]);
  });

  it("answers a coded 503, not a 500, when Nango is configured but unreachable", async () => {
    // The browser walk found /api/integrations/:org/nango/connections returning 500 with an axios ECONNREFUSED stack: the adapter
    // reported "configured" (URL + secret set) and then the catalog read threw. An outage must be a coded answer an operator can read.
    const oauth = mockOAuth();
    oauth.listIntegrations = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:13003");
    });
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings({}),
      oauth,
    });

    await expect(
      service.getOAuthConnections("org-1", { limit: 50, position: null }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
    });
  });

  it("getOAuthConnections reads legacy stripe field when nango map is empty", async () => {
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings({
        stripe: { connectionId: "conn-legacy" },
      }),
      oauth: mockOAuth({
        listIntegrations: vi.fn(async () => [
          { integrationId: "stripe", displayName: "Stripe", provider: "stripe" },
        ]),
      }),
    });

    const result = await service.getOAuthConnections("org-1", { limit: 50, position: null });
    expect(result.items[0]).toMatchObject({
      integrationId: "stripe",
      connected: true,
      connectionId: "conn-legacy",
    });
  });

  it("handleOAuthWebhook saves connectionId into integrations.nango map", async () => {
    const upsert = vi.fn(async (_orgId, patch) => patch);
    const tenantSettings = mockTenantSettings();
    tenantSettings.upsert = upsert;

    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings,
      oauth: mockOAuth(),
    });

    await service.handleOAuthWebhook({
      type: "auth",
      operation: "creation",
      success: true,
      connectionId: "conn-123",
      providerConfigKey: "hubspot",
      tags: { organization_id: "org-1" },
    });

    expect(upsert).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        integrations: expect.objectContaining({
          nango: { hubspot: { connectionId: "conn-123" } },
        }),
      }),
    );
    // The write owns integrations only: echoing locale fields from the read would persist an
    // implicit/absent default through an unrelated OAuth webhook.
    const written = upsert.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(written).not.toHaveProperty("locales");
    expect(written).not.toHaveProperty("defaultLocale");
  });

  it("updateCommsConfig writes integrations without echoing locale fields", async () => {
    const upsert = vi.fn(async (_orgId, patch) => patch);
    const tenantSettings = mockTenantSettings();
    tenantSettings.upsert = upsert;
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings,
      oauth: mockOAuth(),
    });

    await service.updateCommsConfig("org-1", "user-1", {
      emailProvider: "resend",
      fromEmail: "hello@example.test",
    } as never);

    expect(upsert).toHaveBeenCalledTimes(1);
    const written = upsert.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(written).toHaveProperty("integrations");
    expect(written).not.toHaveProperty("locales");
    expect(written).not.toHaveProperty("defaultLocale");
  });

  it("normalizes a registered provider event and publishes it", async () => {
    const { eventBus } = await import("../../kernel/runtime/event-bus");
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue();
    const enqueueProviderEvent = vi.fn(async () => undefined);
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings(),
      oauth: mockOAuth(),
      enqueueProviderEvent,
      providerEventMappings: [
        {
          integrationId: "stripe",
          eventType: "checkout.session.completed",
          normalize: () => ({
            event: "PAYMENT_SUCCEEDED",
            params: { paymentRef: "cs_123" },
            aggregateInstanceId: "inst-1",
          }),
        },
      ],
    });

    await service.handleProviderWebhook({
      connectionId: "conn-1",
      providerConfigKey: "stripe",
      eventId: "evt-1",
      type: "checkout.session.completed",
      payload: { id: "cs_123" },
    });

    expect(enqueueProviderEvent).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", providerEventId: "evt-1" }),
      "conn-1%3Aevt-1",
    );
    publish.mockRestore();
  });

  it("unwraps Nango-forwarded external provider event envelopes", async () => {
    const enqueueProviderEvent = vi.fn(async () => undefined);
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings(),
      oauth: mockOAuth(),
      enqueueProviderEvent,
    });
    const checkoutSession = {
      id: "cs_test_123",
      metadata: { aggregateInstanceId: "inst-1" },
      amount_total: 9999,
      currency: "cad",
    };

    await service.handleProviderWebhook({
      from: "stripe",
      providerConfigKey: "stripe",
      type: "forward",
      connectionId: "conn-1",
      payload: {
        id: "evt_test_123",
        type: "checkout.session.completed",
        data: { object: checkoutSession },
      },
    });

    expect(enqueueProviderEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        eventType: "checkout.session.completed",
        providerEventId: "evt_test_123",
        payload: checkoutSession,
      }),
      "conn-1%3Aevt_test_123",
    );
  });

  it("does not normalize an unregistered provider event", async () => {
    const enqueueProviderEvent = vi.fn(async () => undefined);
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings(),
      oauth: mockOAuth(),
      enqueueProviderEvent,
    });

    await service.handleProviderWebhook({
      connectionId: "conn-1",
      providerConfigKey: "stripe",
      eventId: "evt-1",
      type: "unknown.event",
      payload: { id: "x" },
    });

    expect(enqueueProviderEvent).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", eventType: "unknown.event" }),
      "conn-1%3Aevt-1",
    );
  });

  it("createOAuthConnectSession delegates to Nango adapter", async () => {
    const createConnectSession = vi.fn(async () => ({
      token: "session-tok",
      connectLink: "http://localhost:3009/?session_token=session-tok",
      expiresAt: "2026-01-01T00:00:00.000Z",
    }));

    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings(),
      oauth: mockOAuth({ createConnectSession }),
    });

    const session = await service.createOAuthConnectSession(
      "org-1",
      "user-1",
      "admin@example.com",
      "slack",
    );

    expect(createConnectSession).toHaveBeenCalledWith({
      orgId: "org-1",
      endUserId: "user-1",
      endUserEmail: "admin@example.com",
      integrationId: "slack",
    });
    expect(session.token).toBe("session-tok");
  });
});

describe("integrations.call (SRV-CM-12)", () => {
  const connectedSettings = () =>
    mockTenantSettings({ stripe: { connectionId: "conn-1", connected: true } });

  it("resolves the tenant connection and proxies the canonical request", async () => {
    const proxy = vi.fn(async () => ({ id: "cs_1" }));
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: connectedSettings(),
      oauth: mockOAuth({ proxy }),
    });

    const result = await service.call("org-1", "checkout.read", { sessionId: "cs/1" });

    expect(result).toEqual({ id: "cs_1" });
    // The endpoint came from the binding, not from the caller, and the connection came from tenant settings.
    expect(proxy).toHaveBeenCalledWith(
      expect.objectContaining({
        integrationId: "stripe",
        connectionId: "conn-1",
        method: "GET",
        endpoint: "/v1/checkout/sessions/cs%2F1",
      }),
    );
  });

  it("refuses an operation no connected provider serves, as a coded error", async () => {
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: mockTenantSettings(),
      oauth: mockOAuth(),
    });

    await expect(
      service.call("org-1", "refund.create", { paymentReference: "pi_1", orderRef: "o1" }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("rejects an unknown operation before touching the transport", async () => {
    const proxy = vi.fn();
    const service = createIntegrationsService({
      secrets: mockSecrets(),
      tenantSettings: connectedSettings(),
      oauth: mockOAuth({ proxy }),
    });

    await expect(service.call("org-1", "/v1/customers", {})).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(proxy).not.toHaveBeenCalled();
  });
});
