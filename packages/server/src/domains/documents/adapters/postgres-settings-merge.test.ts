import { describe, expect, it } from "vitest";
import type { TenantAuthConfig, TenantSettingsUpsert } from "../../../kernel/documents/ports";
import { mergeTenantSettingsData, readAgentPolicies } from "./postgres";

/**
 * The "one owner of renames" invariant, at the store boundary (locale initial-set claims an absent
 * slug through the same site-domain service; all other writers omit it).
 *
 * Every settings writer used to carry `slug` forward from the row it had read. A rename between that
 * read and the write therefore put the old slug back — with no audit and no edge purge, so the old
 * host resolved again. The fix is that `slug` is omitted by every writer except the site-domain
 * service (renames and absent-slug claims), and an omitted slug preserves what is stored. This test
 * is the interleaving that used to break: read → rename → branding write.
 */

const AUTH: TenantAuthConfig = {
  providers: [],
  idpIds: {},
  allowPassword: true,
  avatarVisibility: "team",
};

function write(overrides: Partial<TenantSettingsUpsert> = {}): TenantSettingsUpsert {
  return {
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: AUTH,
    ...overrides,
  };
}

describe("tenant settings merge (single slug writer)", () => {
  it("does not revert a rename when an unrelated writer upserts a row it read before the rename", () => {
    // T0: a branding writer reads the document (slug old-site).
    const existingAtRead = { slug: "old-site", branding: { displayName: "Old" } };

    // T1: the site-domain service renames. It is the one writer that passes `slug`.
    const renamed = mergeTenantSettingsData(existingAtRead, write({ slug: "new-site" }));
    expect(renamed.slug).toBe("new-site");

    // T2: the branding writer lands, built from the row it read at T0 — and, as every writer now does,
    // omitting `slug` entirely.
    const branded = mergeTenantSettingsData(renamed, write({ branding: { displayName: "New" } }));

    expect(branded.slug).toBe("new-site");
    expect(branded.branding).toMatchObject({ displayName: "New" });
  });

  it("still writes an explicit slug (the one writer that owns it)", () => {
    const merged = mergeTenantSettingsData({ slug: "old-site" }, write({ slug: "new-site" }));
    expect(merged.slug).toBe("new-site");
  });

  it("carries an explicit null through: the store's clear primitive, which no settings write may use", () => {
    // The merge rule *can* clear, and this pins that it does so because the field was explicitly sent,
    // never because it was omitted. Policy sits one layer up: `TenantSettingsService.upsert` refuses an
    // explicit null (400), because releasing the hostname is a site-domain change — the only surface
    // that owns the audit and edge-cache purge, and it refuses an empty replacement on purpose (G1).
    // So no route reaches this branch today; a future clear must be added there, deliberately.
    const merged = mergeTenantSettingsData({ slug: "old-site" }, write({ slug: null }));
    expect(merged.slug).toBeNull();
  });

  it("keeps a slug on the first insert when a writer omits it (a tenant with no site yet)", () => {
    const merged = mergeTenantSettingsData({}, write());
    expect(merged.slug).toBeNull();
  });

  it("preserves a stored per-agent policy when an unrelated writer omits it (F4 D5)", () => {
    // The same rule as `slug`: an auth or branding write must not delete a tenant's action ceilings. F4 does not
    // add columns for this — the policy lives in this document's jsonb, so "omitted preserves" is the whole guarantee.
    const stored = { agentPolicies: { analyst: { actionsPerRun: 50 } } };
    const merged = mergeTenantSettingsData(stored, write({ branding: { displayName: "New" } }));
    expect(merged.agentPolicies).toEqual({ analyst: { actionsPerRun: 50 } });
  });

  it("writes a per-agent policy when one is sent", () => {
    const merged = mergeTenantSettingsData(
      {},
      write({ agentPolicies: { ops: { actionsPerRun: 4 } } }),
    );
    expect(merged.agentPolicies).toEqual({ ops: { actionsPerRun: 4 } });
  });

  it("drops the deleted old limit authority on read: only actionsPerRun survives (ignored/reset)", () => {
    // A stored dev document written before the LLM RFC still carries agentBudget / agentRuntimePolicy and
    // the old agentPolicies limit fields. They are no longer a second authority: the adapter projects only
    // the action ceiling, so old keys are ignored/reset rather than enforced.
    expect(
      readAgentPolicies({
        analyst: {
          runCeiling: 150_000,
          monthlyBudget: 50_000,
          runsPerMinute: 2,
          allowedModels: ["openai/gpt-4o-mini"],
          actionsPerRun: 6,
        },
        ops: { runsPerMinute: 4 },
      }),
    ).toEqual({ analyst: { actionsPerRun: 6 } });
    expect(readAgentPolicies(null)).toBeNull();
    expect(readAgentPolicies({ broken: "nope" })).toEqual({});

    const merged = mergeTenantSettingsData(
      {
        agentBudget: { runCeiling: 150_000 },
        agentRuntimePolicy: { runsPerMinute: 6 },
      },
      write({ branding: { displayName: "New" } }),
    );
    expect(merged).not.toHaveProperty("agentBudget");
    expect(merged).not.toHaveProperty("agentRuntimePolicy");
  });

  it("never writes the deleted runtime policy key, even when the stored row still has it", () => {
    const stored = {
      agentRuntimePolicy: { maxConcurrentRuns: 3, channels: { worker: { runsPerMinute: 2 } } },
    };
    const omitted = mergeTenantSettingsData(stored, write({ branding: { displayName: "New" } }));
    expect(omitted).not.toHaveProperty("agentRuntimePolicy");
  });

  it("preserves the locale registry when a general settings write omits it", () => {
    const stored = {
      locales: ["en-US", "fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    };
    const merged = mergeTenantSettingsData(stored, { branding: { displayName: "New" } });

    expect(merged.locales).toEqual(["en-US", "fr-CA"]);
    expect(merged.defaultLocale).toBe("fr-CA");
    expect(merged.missingLocalePolicy).toBe("not_found");
  });

  it("preserves unrelated settings when the locale service sends only locale fields", () => {
    const stored = {
      locales: ["en-US"],
      defaultLocale: "en-US",
      seo: { metaTitleTemplate: "Stored" },
      integrations: { googleAnalyticsId: "G-1" },
      auth: { ...AUTH, allowSignUp: true },
    };
    const merged = mergeTenantSettingsData(stored, {
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "redirect",
    });

    expect(merged.locales).toEqual(["en-US", "fr-CA"]);
    expect(merged.seo).toEqual(stored.seo);
    expect(merged.integrations).toEqual(stored.integrations);
    expect(merged.auth).toEqual(stored.auth);
  });

  it("fills first-insert defaults when unrelated fields are omitted", () => {
    const merged = mergeTenantSettingsData(
      {},
      { locales: ["en-US", "fr-CA"], defaultLocale: "en-US", missingLocalePolicy: "redirect" },
    );

    expect(merged.locales).toEqual(["en-US", "fr-CA"]);
    expect(merged.defaultLocale).toBe("en-US");
    expect(merged.seo).toEqual({});
    expect(merged.integrations).toEqual({});
    expect(merged.auth).toMatchObject({ providers: [], allowPassword: true });
  });

  it("never invents locales or a default on an unrelated first insert or write", () => {
    // The old merge filled `locales: ["en-US"]` / `defaultLocale: "en-US"` whenever they were omitted,
    // so any unrelated writer (branding, auth, integrations) materialized an implicit English default.
    const first = mergeTenantSettingsData({}, { branding: { displayName: "New" } });
    expect(first.locales).toBeUndefined();
    expect(first.defaultLocale).toBeUndefined();

    const untouched = mergeTenantSettingsData(
      {},
      write({ locales: undefined, defaultLocale: undefined }),
    );
    expect(untouched.locales).toBeUndefined();
    expect(untouched.defaultLocale).toBeUndefined();

    // Stored values are still preserved when a writer omits them.
    const preserved = mergeTenantSettingsData(
      { locales: ["en-US", "fr-CA"], defaultLocale: "fr-CA" },
      { branding: { displayName: "New" } },
    );
    expect(preserved.locales).toEqual(["en-US", "fr-CA"]);
    expect(preserved.defaultLocale).toBe("fr-CA");

    // An explicit stored null stays null (the tenant is unconfigured, not silently English).
    const nullDefault = mergeTenantSettingsData(
      { locales: [], defaultLocale: null },
      { branding: { displayName: "New" } },
    );
    expect(nullDefault.locales).toEqual([]);
    expect(nullDefault.defaultLocale).toBeNull();
  });

  it("ignores a stored legacy integrations.llm block (LLM settings live in the llm domain)", () => {
    const stored = {
      integrations: {
        llm: { provider: "openai", allowPlatformFallback: true },
        comms: { emailProvider: "resend" },
      },
    };
    const untouched = mergeTenantSettingsData(stored, { branding: { displayName: "New" } });
    expect(untouched.integrations).toEqual({ comms: { emailProvider: "resend" } });

    const replaced = mergeTenantSettingsData(stored, {
      integrations: { llm: { provider: "anthropic" }, nango: {} },
    });
    expect(replaced.integrations).toEqual({ nango: {} });
  });

  it("keeps the targeted comms verification separate from the comms-settings save", () => {
    const verification = {
      verifiedAt: "2026-12-27T12:00:00.000Z",
      result: "sent" as const,
      fingerprint: "a".repeat(64),
    };
    const stored = {
      integrations: { comms: { emailProvider: "resend", fromEmail: "old@example.com" } },
      commsVerification: verification,
    };

    // A comms save omits commsVerification; the store preserves the verification record.
    const saved = mergeTenantSettingsData(stored, {
      integrations: { comms: { emailProvider: "postmark", fromEmail: "new@example.com" } },
    });
    expect(saved.commsVerification).toEqual(verification);
    expect(saved.integrations).toEqual({
      comms: { emailProvider: "postmark", fromEmail: "new@example.com" },
    });

    // A verification write omits integrations; the store preserves the comms settings.
    const verified = mergeTenantSettingsData(stored, {
      commsVerification: { ...verification, verifiedAt: "2026-12-28T12:00:00.000Z" },
    });
    expect(verified.integrations).toEqual({
      comms: { emailProvider: "resend", fromEmail: "old@example.com" },
    });
    expect(verified.commsVerification).toMatchObject({
      verifiedAt: "2026-12-28T12:00:00.000Z",
      fingerprint: "a".repeat(64),
    });
  });
});
