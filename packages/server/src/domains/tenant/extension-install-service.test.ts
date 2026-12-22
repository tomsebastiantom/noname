import { describe, expect, it, vi } from "vitest";
import { ConflictError } from "../../kernel/errors/domain-error";
import type { ExtensionInstallStore } from "./adapters/postgres-installs";
import { createExtensionInstallService, UnknownExtensionError } from "./extension-install-service";

/**
 * EXT-04: every install change names the extension and the revision it was computed from.
 */
function store(overrides: Partial<ExtensionInstallStore> = {}): ExtensionInstallStore {
  return {
    list: vi.fn(async () => []),
    enabledNames: vi.fn(async () => []),
    ensure: vi.fn(async (orgId: string, name: string) => ({
      orgId,
      name,
      version: "1",
      enabled: false,
      config: {},
      revision: 0,
      installedAt: new Date(),
      updatedAt: new Date(),
      updatedBy: null,
    })),
    setEnabled: vi.fn(async (input) => ({
      orgId: input.orgId,
      name: input.name,
      version: "1",
      enabled: input.enabled,
      config: {},
      revision: (input.expectedRevision ?? 0) + 1,
      installedAt: new Date(),
      updatedAt: new Date(),
      updatedBy: input.actor,
    })),
    ...overrides,
  };
}

describe("extension install service", () => {
  it("refuses an unknown extension before touching the store", async () => {
    const fake = store();
    const service = createExtensionInstallService(fake);

    await expect(
      service.setEnabled({
        orgId: "org-1",
        name: "marketing",
        enabled: true,
        expectedRevision: null,
        actor: "admin-1",
      }),
    ).rejects.toBeInstanceOf(UnknownExtensionError);
    expect(fake.setEnabled).not.toHaveBeenCalled();
  });

  it("passes the expected revision through to the store", async () => {
    const fake = store();
    const service = createExtensionInstallService(fake);

    const install = await service.setEnabled({
      orgId: "org-1",
      name: "commerce",
      enabled: true,
      expectedRevision: 3,
      actor: "admin-1",
    });

    expect(fake.setEnabled).toHaveBeenCalledWith({
      orgId: "org-1",
      name: "commerce",
      enabled: true,
      expectedRevision: 3,
      actor: "admin-1",
    });
    expect(install.revision).toBe(4);
  });

  it("surfaces a stale revision as a conflict", async () => {
    const fake = store({
      setEnabled: vi.fn(async () => {
        throw new ConflictError('extension "commerce" is at revision 4, expected 3', {});
      }),
    });
    const service = createExtensionInstallService(fake);

    await expect(
      service.setEnabled({
        orgId: "org-1",
        name: "commerce",
        enabled: false,
        expectedRevision: 3,
        actor: "admin-1",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("lists installs and enabled names from the store", async () => {
    const fake = store({ enabledNames: vi.fn(async () => ["commerce"]) });
    const service = createExtensionInstallService(fake);

    await expect(service.enabledNames("org-1")).resolves.toEqual(["commerce"]);
    await expect(service.list("org-1", { limit: 50, position: null })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

describe("extension install audit", () => {
  it("reports a successful change, and not a failed one", async () => {
    const changes: Array<{ orgId: string; name: string; enabled: boolean; revision: number }> = [];
    const service = createExtensionInstallService(store(), {
      onChanged: (change) => {
        changes.push(change);
      },
    });

    await service.setEnabled({
      orgId: "org-1",
      name: "commerce",
      enabled: true,
      expectedRevision: 2,
      actor: "admin-1",
    });

    expect(changes).toEqual([
      { orgId: "org-1", name: "commerce", enabled: true, revision: 3, actor: "admin-1" },
    ]);
  });

  it("does not report a rejected change", async () => {
    const audit = vi.fn();
    const service = createExtensionInstallService(store(), { onChanged: audit });

    await expect(
      service.setEnabled({
        orgId: "org-1",
        name: "marketing",
        enabled: true,
        expectedRevision: null,
        actor: "admin-1",
      }),
    ).rejects.toBeInstanceOf(UnknownExtensionError);

    expect(audit).not.toHaveBeenCalled();
  });
});
