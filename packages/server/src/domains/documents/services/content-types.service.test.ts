import { describe, expect, it } from "vitest";
import type { ContentTypeDTO } from "../../../kernel/documents/ports";
import { createContentTypesService } from "./content-types.service";

const schema = { fields: [{ key: "name", type: "text" as const }] };

/** Minimal in-memory ContentTypeRegistry: a fresh tenant has no schema rows yet. */
function memoryRegistry() {
  const rows = new Map<string, ContentTypeDTO>();
  let sequence = 0;
  const registry = {
    async createContentType(orgId: string, name: string, value: ContentTypeDTO["schema"]) {
      const created: ContentTypeDTO = {
        id: `type-${++sequence}`,
        orgId,
        name,
        schema: value,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      };
      rows.set(name, created);
      return created;
    },
    async findContentTypes() {
      return [...rows.values()];
    },
    async findContentTypeByName(_orgId: string, name: string) {
      return rows.get(name) ?? null;
    },
    async updateContentType() {
      throw new Error("not used");
    },
  };
  return { registry, rows };
}

describe("fresh content-type registration", () => {
  it("accepts the platform-seeded schema types auth_provider and notification_email", async () => {
    const { registry, rows } = memoryRegistry();
    const service = createContentTypesService(registry);

    for (const name of ["auth_provider", "notification_email"]) {
      const created = await service.create("org-1", name, schema);
      expect(created.name).toBe(name);
      expect(rows.has(name)).toBe(true);
    }
  });

  it("still refuses platform-owned names that are not schema content types", async () => {
    const { registry } = memoryRegistry();
    const service = createContentTypesService(registry);
    for (const name of ["route", "layout", "redirect", "page_tree", "tenant_settings"]) {
      await expect(service.create("org-1", name, schema)).rejects.toThrow(/platform document type/);
    }
  });
});
