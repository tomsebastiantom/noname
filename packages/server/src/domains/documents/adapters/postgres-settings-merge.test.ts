import { describe, expect, it } from "vitest";
import type { TenantAuthConfig, TenantSettingsUpsert } from "../../../kernel/documents/ports";
import { mergeTenantSettingsData } from "./postgres";

/**
 * The "one writer" invariant, at the store boundary.
 *
 * Every settings writer used to carry `slug` forward from the row it had read. A rename between that
 * read and the write therefore put the old slug back — with no audit and no edge purge, so the old
 * host resolved again. The fix is that `slug` is omitted by every writer except the site-domain
 * service, and an omitted slug preserves what is stored. This test is the interleaving that used to
 * break: read → rename → branding write.
 */

const AUTH: TenantAuthConfig = { providers: [], idpIds: {}, allowPassword: true };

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
});
