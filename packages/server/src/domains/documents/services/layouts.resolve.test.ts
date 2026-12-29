import { layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it, vi } from "vitest";
import { documentRow, ORG } from "../test-helpers";
import { createLayoutService } from "./layouts.service";

function serviceWith(row: ReturnType<typeof documentRow> | null) {
  const findDocument = vi.fn(async () => row);
  const service = createLayoutService({ findDocument } as never);
  return { service, findDocument };
}

describe("layout.resolve ownership", () => {
  it("resolves a product key from the shared core when the org has no document", async () => {
    const { service } = serviceWith(null);
    const resolved = await service.resolve(ORG, "no_access", "default");

    expect(resolved?.spec).toEqual(layoutEntry("no_access")?.spec);
    expect(resolved?.renderAs).toBe("panel");
    expect(resolved?.shellRef).toBe("admin_shell");
  });

  it("ignores a non-published product document and uses the core", async () => {
    const draft = {
      ...documentRow("layout-1", "layout"),
      key: "no_access",
      status: "draft" as const,
      data: { spec: { root: "draft", elements: {} } },
    };
    const { service } = serviceWith(draft);
    const resolved = await service.resolve(ORG, "no_access", "default");

    expect(resolved?.spec).toEqual(layoutEntry("no_access")?.spec);
  });

  it("ignores a published org row for a product key: the build owns the page", async () => {
    // A legacy leftover row is not an override: reads never consult it, and the writer refuses to create, edit or
    // publish one. `orgMayOwnLayout` is the one rule both sides consult; see AUDIT-HARDCODED-COPY (2026-12-12) §10.3.
    const leftover = {
      ...documentRow("layout-1", "layout"),
      key: "no_access",
      status: "published" as const,
      data: { spec: { root: "override", elements: {} } },
    };
    const { service, findDocument } = serviceWith(leftover);
    const resolved = await service.resolve(ORG, "no_access", "default");

    expect(resolved?.spec).toEqual(layoutEntry("no_access")?.spec);
    expect(findDocument).not.toHaveBeenCalled();
  });

  it("returns null for a missing tenant-owned key", async () => {
    const { service } = serviceWith(null);
    await expect(service.resolve(ORG, "home", "default")).resolves.toBeNull();
  });

  it("gates platform-only keys by surface", async () => {
    const { service } = serviceWith(null);
    await expect(service.resolve(ORG, "signup", "default")).resolves.toBeNull();

    const platform = await service.resolve(ORG, "signup", "default", {
      surface: "platform",
    });
    expect(platform?.spec).toEqual(layoutEntry("signup")?.spec);
  });

  it("resolves an unknown tenant-created key from the org document", async () => {
    const custom = {
      ...documentRow("layout-1", "layout"),
      key: "custom_page",
      status: "published" as const,
      data: { spec: { root: "custom", elements: {} } },
    };
    const { service } = serviceWith(custom);

    const resolved = await service.resolve(ORG, "custom_page", "default");
    expect(resolved?.spec).toEqual({ root: "custom", elements: {} });
  });

  it("serves neither archived nor unarchived tenant layouts to public reads", async () => {
    for (const status of ["archived", "draft"] as const) {
      const row = {
        ...documentRow("layout-1", "layout"),
        key: "custom_page",
        status,
        data: { spec: { root: "custom", elements: {} } },
      };
      const { service } = serviceWith(row);

      await expect(service.resolve(ORG, "custom_page", "default")).resolves.toBeNull();
      expect(
        (await service.resolve(ORG, "custom_page", "default", { allowUnpublished: true }))?.spec,
      ).toEqual({ root: "custom", elements: {} });
    }
  });

  it("reads the live environment by default and preview only when asked", async () => {
    const { service, findDocument } = serviceWith(null);

    await service.resolve(ORG, "home", "default");
    expect(findDocument).toHaveBeenLastCalledWith(ORG, "layout", "home", "default", "live");

    await service.resolve(ORG, "home", "default", { environment: "preview" });
    expect(findDocument).toHaveBeenLastCalledWith(ORG, "layout", "home", "default", "preview");
  });
});
