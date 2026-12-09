import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { ORCHESTRATE_TOOL_IDS } from "./mastra/guards";
import { createAgentRegistryService } from "./registry-service";

const fakeProvisioner = {
  ensureAgentActor: vi.fn(async () => ({
    key: { type: "serviceaccount", keyId: "k1", key: "k", userId: "u1" },
    zitadelUserId: "u1",
  })),
  deprovisionAgentActor: vi.fn(async () => {}),
};

describe("createAgentRegistryService", () => {
  it("grants agent owner tuple on register", async () => {
    const grant = vi.fn();
    const storage = {
      create: vi.fn(async () => ({
        id: "agent-1",
        orgId: "org-1",
        slug: "landing-helper",
        label: "Landing helper",
        ownerUserId: "user-alice",
        allowedTools: [],
        createdAt: new Date(),
      })),
      list: vi.fn(),
      findById: vi.fn(),
      findBySlug: vi.fn(),
      delete: vi.fn(),
    };
    const registry = createAgentRegistryService({
      provisioner: fakeProvisioner,
      storage,
      authorization: {
        check: vi.fn(),
        grant,
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(),
        listDirectUserPublishers: vi.fn(),
        listRelationTuples: vi.fn(async () => []),
      },
      resolveCreatorPermissions: vi.fn(async () => [PERMISSIONS.CONTENT_DRAFT_WRITE]),
    });

    await registry.register(
      "org-1",
      { slug: "landing-helper" },
      { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    );

    expect(grant).toHaveBeenCalledWith({
      namespace: "Agent",
      objectId: "landing-helper",
      relation: "owners",
      subject: { type: "User", id: "user-alice" },
    });
  });

  it("defaults allowedTools to orchestrate tool ids when omitted", async () => {
    const create = vi.fn(async () => ({
      id: "agent-1",
      orgId: "org-1",
      slug: "landing-helper",
      label: "Landing helper",
      ownerUserId: "user-alice",
      allowedTools: [
        "readAnalytics",
        "readDocument",
        "listFolderDocuments",
        "nango_trigger",
        "generateLayoutDraft",
        "generateContentDraft",
        "generateAggregateTypeDraft",
      ],
      createdAt: new Date(),
    }));
    const registry = createAgentRegistryService({
      provisioner: fakeProvisioner,
      storage: {
        create,
        list: vi.fn(),
        findById: vi.fn(),
        findBySlug: vi.fn(),
        delete: vi.fn(),
      },
      authorization: {
        check: vi.fn(),
        grant: vi.fn(),
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(),
        listDirectUserPublishers: vi.fn(),
        listRelationTuples: vi.fn(async () => []),
      },
      resolveCreatorPermissions: vi.fn(async () => [PERMISSIONS.CONTENT_DRAFT_WRITE]),
    });

    await registry.register(
      "org-1",
      { slug: "landing-helper" },
      { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        // Derived, not restated: an untyped agent's default is "every registered orchestrate tool", and F4 grew that
        // list by ten (the shared reads and the four new propose tools). Comparing against the constant keeps this
        // test about the *rule* rather than about a copy of the list.
        allowedTools: [...ORCHESTRATE_TOOL_IDS],
      }),
    );
  });

  it("delegates collection editor only when creator has edit access", async () => {
    const check = vi.fn(async () => true);
    const grant = vi.fn();
    const storage = {
      create: vi.fn(),
      list: vi.fn(),
      findById: vi.fn(async () => ({
        id: "agent-1",
        orgId: "org-1",
        slug: "landing-helper",
        label: "Landing helper",
        ownerUserId: "user-alice",
        allowedTools: [],
        createdAt: new Date(),
      })),
      findBySlug: vi.fn(),
      delete: vi.fn(),
    };
    const registry = createAgentRegistryService({
      provisioner: fakeProvisioner,
      storage,
      authorization: {
        check,
        grant,
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(),
        listDirectUserPublishers: vi.fn(),
        listRelationTuples: vi.fn(async () => []),
      },
      resolveCreatorPermissions: vi.fn(async () => [PERMISSIONS.CONTENT_DRAFT_WRITE]),
    });

    await registry.grantCollectionEditor("org-1", "agent-1", "marketing", {
      userId: "user-alice",
      userToken: "token",
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });

    expect(check).toHaveBeenCalledWith({
      subject: { type: "User", id: "user-alice" },
      permission: "edit",
      namespace: "Collection",
      objectId: "marketing",
    });
    expect(grant).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "marketing",
      relation: "editors",
      subject: { type: "Agent", id: "landing-helper" },
    });
  });

  function registryWith(create: ReturnType<typeof vi.fn>) {
    return createAgentRegistryService({
      provisioner: fakeProvisioner,
      storage: {
        create,
        list: vi.fn(),
        findById: vi.fn(),
        findBySlug: vi.fn(),
        delete: vi.fn(),
      } as never,
      authorization: {
        check: vi.fn(),
        grant: vi.fn(),
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(),
        listDirectUserPublishers: vi.fn(),
        listRelationTuples: vi.fn(async () => []),
      },
      resolveCreatorPermissions: vi.fn(async () => [PERMISSIONS.CONTENT_DRAFT_WRITE]),
    });
  }

  it("rejects an unknown catalogue type and never stores the agent", async () => {
    const create = vi.fn();
    const registry = registryWith(create);

    await expect(
      registry.register(
        "org-1",
        { slug: "mystery", agentType: "not-a-type" },
        { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
      ),
    ).rejects.toThrow(/unknown agent type/);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a registration whose tools are outside the catalogue", async () => {
    const create = vi.fn();
    const registry = registryWith(create);

    await expect(
      registry.register(
        "org-1",
        { slug: "analyst-one", agentType: "analyst", allowedTools: ["nango_trigger"] },
        { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
      ),
    ).rejects.toThrow(/nango_trigger is outside the analyst catalogue/);
    expect(create).not.toHaveBeenCalled();
  });

  it("defaults a typed agent's tools to its catalogue, not the global set", async () => {
    const create = vi.fn(async (input: { allowedTools: string[] }) => ({
      id: "agent-1",
      orgId: "org-1",
      slug: "site-builder",
      label: "Site builder",
      ownerUserId: "user-alice",
      allowedTools: input.allowedTools,
      agentType: "site_builder",
      createdAt: new Date(),
    }));
    const registry = registryWith(create);

    await registry.register(
      "org-1",
      { slug: "site-builder", agentType: "site_builder" },
      { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: "site_builder",
        // F4 §5.2's target state: the live editor write is gone from the typed ceiling (D10) and the shared read
        // inventory replaced it. The registration defaults to the catalogue, so this is the catalogue's own line.
        allowedTools: [
          "readContentInventory",
          "generateLayoutDraft",
          "generateContentDraft",
          "readDocument",
        ],
      }),
    );
  });
});
