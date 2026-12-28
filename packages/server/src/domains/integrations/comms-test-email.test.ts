import { describe, expect, it, vi } from "vitest";
import type { TenantSettingsDTO, TenantSettingsService } from "../../kernel/documents/ports";
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import { ProviderSendError } from "../../kernel/errors/provider-send-error";
import { defaultTenantSettings } from "../documents/services/tenant-defaults";
import type { CommsCredentials, SecretStorePort, SecretsService } from "../secrets/ports";
import { createSecretsService } from "../secrets/service";
import { createIntegrationsService } from "./service";

const CREDENTIALS = {
  provider: "resend" as const,
  apiKey: "re_canary_secret_key",
  secretKey: "sk_canary_secret",
  fromEmail: "noreply@example.com",
  fromName: "Example Store",
};

const TEST_INPUT = {
  recipient: "owner@example.com",
  subject: "Test email from your site",
  body: "This is a test message from the site email settings.",
};

function mutableSettings(integrations: Record<string, unknown> = {}, orgId = "org-1") {
  let row: TenantSettingsDTO = {
    id: "ts-1",
    orgId,
    ...defaultTenantSettings(),
    integrations: integrations as TenantSettingsDTO["integrations"],
  };
  const upsert = vi.fn(async (_orgId, patch) => {
    row = {
      ...row,
      ...patch,
      seo: patch.seo ?? row.seo,
      auth: patch.auth ?? row.auth,
      integrations: patch.integrations ?? row.integrations,
      commsVerification:
        patch.commsVerification !== undefined ? patch.commsVerification : row.commsVerification,
    } as TenantSettingsDTO;
    return row;
  });
  const tenantSettings: TenantSettingsService = {
    get: vi.fn(async () => row),
    upsert,
    resolveStoreSlug: vi.fn(async () => orgId),
    findOrgIdByOAuthConnectionId: vi.fn(async () => orgId),
  };
  return { tenantSettings, current: () => row, upsert };
}

function credentialsFromSettings(
  settings: ReturnType<typeof mutableSettings>,
  initial = CREDENTIALS,
) {
  let apiKey = initial.apiKey;
  const secretKey = initial.secretKey;
  const service: SecretsService = {
    resolveCommsCredentials: vi.fn(async () => {
      const comms = settings.current().integrations.comms;
      if (!comms) return null;
      return {
        provider: comms.emailProvider ?? initial.provider,
        apiKey,
        secretKey,
        fromEmail: comms.fromEmail ?? initial.fromEmail,
        fromName: comms.fromName ?? initial.fromName,
        domain: comms.mailgunDomain,
      };
    }),
    putOrgSecret: vi.fn(),
    invalidateCommsCache: vi.fn(),
    hasOrgSecret: vi.fn(async () => false),
    getOrgSecret: vi.fn(async () => null),
  };
  return {
    service,
    rotate(nextApiKey: string) {
      apiKey = nextApiKey;
    },
  };
}

function fixedSecrets(resolved: CommsCredentials | null): SecretsService {
  return {
    resolveCommsCredentials: vi.fn(async () => resolved),
    putOrgSecret: vi.fn(),
    invalidateCommsCache: vi.fn(),
    hasOrgSecret: vi.fn(async () => false),
    getOrgSecret: vi.fn(async () => null),
  };
}

describe("sendTestEmail (UX-INT-03)", () => {
  it("sends with localized copy and the resolved credentials, then records targeted verification", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(sender.send).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "resend",
        apiKey: CREDENTIALS.apiKey,
        fromEmail: "noreply@example.com",
      }),
      {
        to: TEST_INPUT.recipient,
        subject: TEST_INPUT.subject,
        html: `<p>${TEST_INPUT.body}</p>`,
        text: TEST_INPUT.body,
      },
    );
    const verifiedAt = result.lastVerifiedAt;
    expect(result).toMatchObject({
      status: "sent",
      provider: "resend",
      messageId: "msg-1",
      lastVerifiedResult: "sent",
    });
    expect(typeof verifiedAt).toBe("string");

    // The verification write is targeted: it carries no integrations snapshot that could revert
    // a concurrent save, and it stores a non-secret fingerprint instead of the key.
    expect(settings.upsert).toHaveBeenCalledTimes(1);
    const written = settings.upsert.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(written)).toEqual(["commsVerification"]);
    expect(settings.current().commsVerification).toMatchObject({
      verifiedAt,
      result: "sent",
    });
    expect(settings.current().commsVerification?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(settings.current().commsVerification?.fingerprint).not.toContain(CREDENTIALS.apiKey);
    expect(settings.current().commsVerification?.fingerprint).not.toContain(CREDENTIALS.secretKey);

    await expect(service.getCommsConfig("org-1")).resolves.toMatchObject({
      emailProvider: "resend",
      hasOrgKey: false,
      verificationState: "verified",
      lastVerifiedAt: verifiedAt,
      lastVerifiedResult: "sent",
    });
    // The secret never leaves the server, including through the response.
    expect(JSON.stringify(result)).not.toContain(CREDENTIALS.apiKey);
    expect(JSON.stringify(result)).not.toContain(CREDENTIALS.secretKey);
  });

  it("reports a provider rejection truthfully without recording verification or leaking the key", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => {
        throw new ProviderSendError(
          "resend",
          401,
          `Resend send failed (401): invalid key ${CREDENTIALS.apiKey}`,
        );
      }),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toMatchObject({ status: "failed", provider: "resend" });
    expect(result.error).toContain("Resend send failed (401)");
    expect(result.error).not.toContain(CREDENTIALS.apiKey);
    expect(result.lastVerifiedAt).toBeUndefined();
    expect(settings.upsert).not.toHaveBeenCalled();
    expect(settings.current().commsVerification).toBeUndefined();
  });

  it("uses a reason code when a provider rejection carries no safe detail", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => {
        throw new ProviderSendError("resend", 500, "   ");
      }),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({
      status: "failed",
      provider: "resend",
      reason: "provider_rejected",
    });
    expect(result).not.toHaveProperty("error");
  });

  it("reports a provider transport failure as unconfirmed, not as a rejection", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => {
        throw new ProviderSendError("resend", null, "Resend request failed: timeout");
      }),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({
      status: "unconfirmed",
      provider: "resend",
      reason: "provider_no_response",
    });
    expect(settings.upsert).not.toHaveBeenCalled();
  });

  it("reports a verification persistence failure as unconfirmed, not as a provider failure", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
    };
    settings.upsert.mockRejectedValueOnce(new Error("database unavailable"));
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({
      status: "unconfirmed",
      provider: "resend",
      messageId: "msg-1",
      reason: "verification_not_saved",
    });
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(settings.current().commsVerification).toBeUndefined();
    expect(result.lastVerifiedAt).toBeUndefined();
  });

  it("returns a deterministic no-credentials reason without calling the transport", async () => {
    const settings = mutableSettings({});
    const sender = { send: vi.fn() };
    const service = createIntegrationsService({
      secrets: fixedSecrets(null),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({ status: "failed", reason: "no_credentials" });
    expect(result).not.toHaveProperty("error");
    expect(sender.send).not.toHaveBeenCalled();
    expect(settings.upsert).not.toHaveBeenCalled();
  });

  it("reports a credential-resolution failure before any send", async () => {
    const settings = mutableSettings({});
    const sender = { send: vi.fn() };
    const secrets = fixedSecrets(null);
    secrets.resolveCommsCredentials = vi.fn(async () => {
      throw new Error("Vault unreachable");
    });
    const service = createIntegrationsService({
      secrets,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({ status: "failed", reason: "credentials_unavailable" });
    expect(sender.send).not.toHaveBeenCalled();
    expect(settings.upsert).not.toHaveBeenCalled();
  });

  it("refuses an SMS provider instead of pretending it sent email", async () => {
    const settings = mutableSettings({});
    const sender = { send: vi.fn() };
    const service = createIntegrationsService({
      secrets: fixedSecrets({ ...CREDENTIALS, provider: "twilio" }),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({
      status: "failed",
      provider: "twilio",
      reason: "sms_provider",
    });
    expect(result).not.toHaveProperty("error");
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("requires a saved From email before calling the sender", async () => {
    const settings = mutableSettings({});
    const sender = { send: vi.fn() };
    const service = createIntegrationsService({
      secrets: fixedSecrets({ ...CREDENTIALS, fromEmail: undefined }),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", TEST_INPUT);

    expect(result).toEqual({
      status: "failed",
      provider: "resend",
      reason: "missing_from_address",
    });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("keeps verification when the saved sending config is unchanged", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    await service.sendTestEmail("org-1", TEST_INPUT);
    const saved = await service.updateCommsConfig("org-1", "actor-1", {
      emailProvider: "resend",
      fromEmail: "noreply@example.com",
      fromName: "Example Store",
    });

    expect(saved.verificationState).toBe("verified");
    expect(saved.lastVerifiedAt).toBeDefined();
    expect(settings.current().commsVerification).toBeDefined();
  });

  it("marks verification stale after a save that changes the sending config", async () => {
    const settings = mutableSettings({
      comms: { emailProvider: "resend", fromEmail: "old@example.com", fromName: "Example Store" },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    await service.sendTestEmail("org-1", TEST_INPUT);
    const saved = await service.updateCommsConfig("org-1", "actor-1", {
      emailProvider: "resend",
      fromEmail: "new@example.com",
      fromName: "Example Store",
    });

    // The save never clears the stored record; the read reports it stale because the fingerprint
    // no longer matches the effective credentials.
    expect(settings.current().commsVerification).toBeDefined();
    expect(saved.verificationState).toBe("stale");
    expect(saved.lastVerifiedAt).toBeUndefined();
    expect(saved.lastVerifiedResult).toBeUndefined();
    expect(settings.current().integrations.comms?.fromEmail).toBe("new@example.com");
  });

  it("marks verification stale after a credential rotation", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const sent = await service.sendTestEmail("org-1", TEST_INPUT);
    expect(sent.status).toBe("sent");
    secrets.rotate("re_rotated_key");

    const config = await service.getCommsConfig("org-1");

    expect(config.verificationState).toBe("stale");
    expect(config.lastVerifiedAt).toBeUndefined();
    expect(settings.current().commsVerification).toBeDefined();
  });

  it("treats a legacy record without a fingerprint as stale rather than verified", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    settings.tenantSettings.upsert = vi.fn(async () => settings.current());
    const secrets = credentialsFromSettings(settings);
    // Simulate an older JSONB record that lacks the fingerprint.
    (settings.current() as TenantSettingsDTO).commsVerification = {
      verifiedAt: "2026-12-27T12:00:00.000Z",
      result: "sent",
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
    });

    const config = await service.getCommsConfig("org-1");

    expect(config.verificationState).toBe("stale");
    expect(config.lastVerifiedAt).toBeUndefined();
  });

  it("preserves deterministic adapter validation and availability reasons", async () => {
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "noreply@example.com",
        fromName: "Example Store",
      },
    });
    const secrets = credentialsFromSettings(settings);
    const sender = {
      send: vi
        .fn()
        .mockRejectedValueOnce(
          new ValidationError("secretKey", "SES requires secretKey in Vault comms payload"),
        )
        .mockRejectedValueOnce(new ValidationError("custom", "bad provider field"))
        .mockRejectedValueOnce(new ServiceUnavailableError("Resend sender cannot send via twilio")),
    };
    const service = createIntegrationsService({
      secrets: secrets.service,
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    await expect(service.sendTestEmail("org-1", TEST_INPUT)).resolves.toEqual({
      status: "failed",
      provider: "resend",
      reason: "sender_secret_missing",
    });
    await expect(service.sendTestEmail("org-1", TEST_INPUT)).resolves.toEqual({
      status: "failed",
      provider: "resend",
      reason: "sender_validation",
    });
    await expect(service.sendTestEmail("org-1", TEST_INPUT)).resolves.toEqual({
      status: "failed",
      provider: "resend",
      reason: "provider_unavailable",
    });
  });

  it("invalidates cached resolved credentials when a save changes sender fields", async () => {
    const previousTtl = process.env.SECRETS_COMMS_CACHE_TTL_SEC;
    process.env.SECRETS_COMMS_CACHE_TTL_SEC = "60";
    try {
      const orgId = "org-cache-save";
      const settings = mutableSettings(
        {
          comms: {
            emailProvider: "resend",
            fromEmail: "old@example.com",
            fromName: "Example Store",
          },
        },
        orgId,
      );
      const store: SecretStorePort = {
        putOrgSecret: vi.fn(async () => undefined),
        getOrgSecret: vi.fn(async () => ({ apiKey: "re_cache_key" })),
        hasOrgSecret: vi.fn(async () => true),
        getPlatformSecret: vi.fn(async () => null),
      };
      const realSecrets = createSecretsService({
        store,
        tenantSettings: settings.tenantSettings,
      });
      realSecrets.invalidateCommsCache(orgId);
      const sender = {
        send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
      };
      const service = createIntegrationsService({
        secrets: realSecrets,
        tenantSettings: settings.tenantSettings,
        emailSender: sender,
      });

      await expect(service.sendTestEmail(orgId, TEST_INPUT)).resolves.toMatchObject({
        status: "sent",
      });
      const saved = await service.updateCommsConfig(orgId, "actor-1", {
        emailProvider: "resend",
        fromEmail: "new@example.com",
        fromName: "Example Store",
      });

      // Without cache invalidation, resolveCommsCredentials would replay the first (old) from
      // address for the TTL window and this would still look verified.
      expect(saved.verificationState).toBe("stale");
      expect(saved.lastVerifiedAt).toBeUndefined();
      realSecrets.invalidateCommsCache(orgId);
    } finally {
      if (previousTtl === undefined) delete process.env.SECRETS_COMMS_CACHE_TTL_SEC;
      else process.env.SECRETS_COMMS_CACHE_TTL_SEC = previousTtl;
    }
  });

  it("a first save does not invent verification", async () => {
    const settings = mutableSettings({});
    const service = createIntegrationsService({
      secrets: credentialsFromSettings(settings).service,
      tenantSettings: settings.tenantSettings,
    });

    const saved = await service.updateCommsConfig("org-1", "actor-1", {
      emailProvider: "resend",
    });

    expect(saved.verificationState).toBe("none");
    expect(saved.lastVerifiedAt).toBeUndefined();
    expect(saved.lastVerifiedResult).toBeUndefined();
    expect(settings.current().commsVerification).toBeUndefined();
  });
});
