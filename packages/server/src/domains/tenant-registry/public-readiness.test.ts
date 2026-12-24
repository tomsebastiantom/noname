import { describe, expect, it, vi } from "vitest";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import type { TenantDirectoryEntry, TenantDirectoryStore } from "./ports";
import { createPublicSiteReadiness } from "./public-readiness";

function entry(overrides: Partial<TenantDirectoryEntry> = {}): TenantDirectoryEntry {
  return {
    orgId: "org-1",
    slug: "yogastore",
    status: "active",
    plan: null,
    region: null,
    excludedReason: null,
    provisioningState: "ready",
    isPlatform: false,
    purgeState: null,
    createdAt: new Date("2026-12-24T00:00:00Z"),
    updatedAt: new Date("2026-12-24T00:00:00Z"),
    ...overrides,
  };
}

function readiness(options: {
  directory?: TenantDirectoryEntry | null;
  settings?: {
    locales?: string[];
    defaultLocale?: string | null;
    missingLocalePolicy?: "not_found" | "redirect";
  } | null;
  platformOrgId?: string | null;
  fresh?: boolean;
}) {
  const get = vi.fn(async () => options.settings ?? null);
  const getFresh = vi.fn(async () => options.settings ?? null);
  const directory = {
    get: vi.fn(async () => options.directory ?? null),
  } as unknown as Pick<TenantDirectoryStore, "get">;
  const tenantSettings = {
    get,
    ...(options.fresh === false ? {} : { getFresh }),
  } as unknown as Pick<TenantSettingsService, "get" | "getFresh">;
  return {
    authority: createPublicSiteReadiness({
      directory,
      tenantSettings,
      platformOrgId: options.platformOrgId ?? null,
    }),
    get,
    getFresh,
  };
}

describe("public site readiness authority", () => {
  it("is ready only with an active, ready, non-excluded directory row and an explicit enabled default", async () => {
    const h = readiness({
      directory: entry(),
      settings: { locales: ["fr-CA", "en-US"], defaultLocale: "fr-CA" },
    });
    await expect(h.authority.status("org-1")).resolves.toEqual({ ready: true });
    // Fresh read: a stale 30s cache must not hide a default that provisioning just wrote.
    expect(h.getFresh).toHaveBeenCalledWith("org-1");
    expect(h.get).not.toHaveBeenCalled();
  });

  it.each([
    ["missing directory row", { directory: null }, "missing"],
    ["inactive tenant", { directory: entry({ status: "suspended" }) }, "inactive"],
    ["excluded tenant", { directory: entry({ excludedReason: "legal hold" }) }, "excluded"],
    [
      "provisioning not ready",
      { directory: entry({ provisioningState: "in_progress" }) },
      "not_ready",
    ],
    [
      "no explicit default",
      { directory: entry(), settings: { locales: ["en-US"], defaultLocale: null } },
      "no_default",
    ],
    [
      "default not in stored locales",
      { directory: entry(), settings: { locales: ["en-US"], defaultLocale: "fr-CA" } },
      "no_default",
    ],
    ["no settings row at all", { directory: entry(), settings: null }, "no_default"],
  ] as const)("denies %s", async (_label, options, reason) => {
    const h = readiness(options as Parameters<typeof readiness>[0]);
    await expect(h.authority.status("org-1")).resolves.toEqual({ ready: false, reason });
  });

  it("exempts the platform org and platform-flagged rows", async () => {
    // Configured platform org id: ready even before/without a directory row.
    const byEnv = readiness({
      platformOrgId: "platform-org",
      directory: null,
      settings: null,
    });
    await expect(byEnv.authority.status("platform-org")).resolves.toEqual({ ready: true });

    // A directory row flagged isPlatform is ready too (init:platform-accounts path).
    const byFlag = readiness({
      platformOrgId: null,
      directory: entry({ orgId: "platform-2", isPlatform: true, provisioningState: "pending" }),
      settings: null,
    });
    await expect(byFlag.authority.status("platform-2")).resolves.toEqual({ ready: true });
  });
});
