import { describe, expect, it, vi } from "vitest";
import type { TenantSettingsDTO, TenantSettingsService } from "../../kernel/documents/ports";
import { defaultTenantSettings } from "../documents/services/tenant-defaults";
import type { CommsCredentials, SecretsService } from "../secrets/ports";
import { createIntegrationsService } from "./service";

const CREDENTIALS = {
  provider: "resend" as const,
  apiKey: "re_canary_secret_key",
  fromEmail: "noreply@example.com",
};

function mutableSettings(integrations: Record<string, unknown> = {}) {
  let row: TenantSettingsDTO = {
    id: "ts-1",
    orgId: "org-1",
    ...defaultTenantSettings(),
    integrations: integrations as TenantSettingsDTO["integrations"],
  };
  const tenantSettings: TenantSettingsService = {
    get: vi.fn(async () => row),
    upsert: vi.fn(async (_orgId, patch) => {
      row = {
        ...row,
        ...patch,
        integrations: patch.integrations ?? row.integrations,
      } as TenantSettingsDTO;
      return row;
    }),
    resolveStoreSlug: vi.fn(async () => "org-1"),
    findOrgIdByOAuthConnectionId: vi.fn(async () => "org-1"),
  };
  return { tenantSettings, current: () => row };
}

function secrets(resolved: CommsCredentials | null): SecretsService {
  return {
    resolveCommsCredentials: vi.fn(async () => resolved),
    putOrgSecret: vi.fn(),
    hasOrgSecret: vi.fn(async () => false),
    getOrgSecret: vi.fn(async () => null),
  };
}

describe("sendTestEmail (UX-INT-03)", () => {
  it("sends through the resolved credentials, then records verification and returns it", async () => {
    const settings = mutableSettings({
      comms: { emailProvider: "resend", fromEmail: "noreply@example.com" },
    });
    const sender = {
      send: vi.fn(async () => ({ provider: "resend", messageId: "msg-1" })),
    };
    const service = createIntegrationsService({
      secrets: secrets(CREDENTIALS),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", "owner@example.com");

    expect(sender.send).toHaveBeenCalledWith(
      CREDENTIALS,
      expect.objectContaining({ to: "owner@example.com" }),
    );
    const verifiedAt = result.lastVerifiedAt;
    expect(result).toMatchObject({
      status: "sent",
      provider: "resend",
      messageId: "msg-1",
      lastVerifiedResult: "sent",
    });
    expect(typeof verifiedAt).toBe("string");
    expect(settings.current().integrations.comms).toMatchObject({
      emailProvider: "resend",
      fromEmail: "noreply@example.com",
      lastVerified: { verifiedAt, result: "sent" },
    });
    await expect(service.getCommsConfig("org-1")).resolves.toMatchObject({
      emailProvider: "resend",
      hasOrgKey: false,
      lastVerifiedAt: verifiedAt,
      lastVerifiedResult: "sent",
    });
    // The secret never leaves the server, including through the response.
    expect(JSON.stringify(result)).not.toContain(CREDENTIALS.apiKey);
  });

  it("reports a provider failure truthfully without recording verification or leaking the key", async () => {
    const settings = mutableSettings({
      comms: { emailProvider: "resend", fromEmail: "noreply@example.com" },
    });
    const sender = {
      send: vi.fn(async () => {
        throw new Error(`Resend send failed (401): invalid key ${CREDENTIALS.apiKey}`);
      }),
    };
    const service = createIntegrationsService({
      secrets: secrets(CREDENTIALS),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", "owner@example.com");

    expect(result).toMatchObject({ status: "failed", provider: "resend" });
    expect(result.error).toContain("Resend send failed (401)");
    expect(result.error).not.toContain(CREDENTIALS.apiKey);
    expect(result.lastVerifiedAt).toBeUndefined();
    expect(settings.tenantSettings.upsert).not.toHaveBeenCalled();
    expect(settings.current().integrations.comms).not.toHaveProperty("lastVerified");
  });

  it("returns a truthful failure when no email credentials are configured", async () => {
    const settings = mutableSettings({});
    const sender = { send: vi.fn() };
    const service = createIntegrationsService({
      secrets: secrets(null),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", "owner@example.com");

    expect(result.status).toBe("failed");
    expect(result.error).toContain("No email provider credentials are configured");
    expect(sender.send).not.toHaveBeenCalled();
    expect(settings.tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses an SMS provider instead of pretending it sent email", async () => {
    const settings = mutableSettings({});
    const sender = { send: vi.fn() };
    const service = createIntegrationsService({
      secrets: secrets({ ...CREDENTIALS, provider: "twilio" }),
      tenantSettings: settings.tenantSettings,
      emailSender: sender,
    });

    const result = await service.sendTestEmail("org-1", "owner@example.com");

    expect(result.status).toBe("failed");
    expect(result.error).toContain("SMS provider");
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("saving comms settings never sets, clears or drops a prior verification", async () => {
    const verification = {
      verifiedAt: "2026-12-27T12:00:00.000Z",
      result: "sent",
    };
    const settings = mutableSettings({
      comms: {
        emailProvider: "resend",
        fromEmail: "old@example.com",
        gateMode: "enforce",
        lastVerified: verification,
      },
    });
    const service = createIntegrationsService({
      secrets: secrets(CREDENTIALS),
      tenantSettings: settings.tenantSettings,
    });

    const saved = await service.updateCommsConfig("org-1", "actor-1", {
      emailProvider: "resend",
      fromEmail: "new@example.com",
    });

    expect(saved.lastVerifiedAt).toBe(verification.verifiedAt);
    expect(saved.lastVerifiedResult).toBe("sent");
    expect(settings.current().integrations.comms).toMatchObject({
      fromEmail: "new@example.com",
      gateMode: "enforce",
      lastVerified: verification,
    });
  });

  it("a first save does not invent verification", async () => {
    const settings = mutableSettings({});
    const service = createIntegrationsService({
      secrets: secrets(CREDENTIALS),
      tenantSettings: settings.tenantSettings,
    });

    const saved = await service.updateCommsConfig("org-1", "actor-1", {
      emailProvider: "resend",
    });

    expect(saved.lastVerifiedAt).toBeUndefined();
    expect(saved.lastVerifiedResult).toBeUndefined();
    expect(settings.current().integrations.comms).not.toHaveProperty("lastVerified");
  });
});
