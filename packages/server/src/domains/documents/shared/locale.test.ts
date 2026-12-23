import { describe, expect, it, vi } from "vitest";
import type { DocumentStorage } from "../../../kernel/documents/ports";
import { resolveTenantLocales } from "./locale";

function storageWith(settings: { locales: string[]; defaultLocale: string } | null) {
  const getTenantSettings = vi.fn(async () => settings);
  return { storage: { getTenantSettings } as unknown as DocumentStorage, getTenantSettings };
}

describe("resolveTenantLocales", () => {
  it("uses the provided settings reader instead of reading storage again", async () => {
    const { storage, getTenantSettings } = storageWith(null);
    const readSettings = vi.fn(async () => ({ locales: ["fr"], defaultLocale: "fr" }));

    const result = await resolveTenantLocales(storage, "org-1", readSettings);

    expect(result).toEqual({
      locales: ["fr"],
      defaultLocale: "fr",
      missingLocalePolicy: "not_found",
    });
    expect(readSettings).toHaveBeenCalledWith("org-1");
    // One settings read per request is the point: the storage handle must not be touched.
    expect(getTenantSettings).not.toHaveBeenCalled();
  });

  it("falls back to defaults when the reader has no settings", async () => {
    const { storage, getTenantSettings } = storageWith(null);
    const readSettings = vi.fn(async () => null);

    const result = await resolveTenantLocales(storage, "org-1", readSettings);

    expect(result.defaultLocale).toBe("en-US");
    expect(getTenantSettings).not.toHaveBeenCalled();
  });
});
