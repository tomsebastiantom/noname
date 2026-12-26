import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { createAgentRegistryService } from "./registry-service";
import { ORCHESTRATE_TOOL_IDS } from "./tool-definitions/active-tools";

const fakeProvisioner = {
  ensureAgentActor: vi.fn(async () => ({
    key: { type: "serviceaccount", keyId: "k1", key: "k", userId: "u1" },
    zitadelUserId: "u1",
  })),
  deprovisionAgentActor: vi.fn(async () => {}),
};

/**
 * A registered agent's slug is the `Agent` namespace's object id (Keto namespaces are global, so tenant isolation
 * lives in the id), so the stored value is always `<orgId>:<name>`. Callers may pass the tenant-local name; the
 * service scopes it from the authenticated org before writing. DEF-WE-1's defect was that an invalid object id was
 * refused *after* the row had been inserted, leaving an owner-less agent.
 */
const SCOPED = "org-1:landing-helper";

describe("createAgentRegistryService", () => {
  it("grants agent owner tuple on register", async () => {
    const grant = vi.fn();
    const storage = {
      create: vi.fn(async () => ({
        id: "agent-1",
        orgId: "org-1",
        slug: SCOPED,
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
      { slug: SCOPED },
      { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    );

    expect(grant).toHaveBeenCalledWith({
      namespace: "Agent",
      objectId: SCOPED,
      relation: "owners",
      subject: { type: "User", id: "user-alice" },
    });
  });

  it("defaults allowedTools to orchestrate tool ids when omitted", async () => {
    const create = vi.fn(async () => ({
      id: "agent-1",
      orgId: "org-1",
      slug: SCOPED,
      label: "Landing helper",
      ownerUserId: "user-alice",
      allowedTools: [
        "readAnalytics",
        "readDocument",
        "listFolderDocuments",
        "nango_trigger",
        "generateLayoutDraft",
        "generateContentDraft",
        "generateStateMachineDraft",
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
      { slug: SCOPED },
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
        slug: SCOPED,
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
      objectId: "org-1:marketing",
    });
    expect(grant).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
      relation: "editors",
      subject: { type: "Agent", id: SCOPED },
    });
  });

  function registryWith(create: ReturnType<typeof vi.fn>, deleteRow = vi.fn()) {
    return createAgentRegistryService({
      provisioner: fakeProvisioner,
      storage: {
        create,
        list: vi.fn(),
        findById: vi.fn(),
        findBySlug: vi.fn(),
        delete: deleteRow,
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
        { slug: "org-1:mystery", agentType: "not-a-type" },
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
        { slug: "org-1:analyst-one", agentType: "analyst", allowedTools: ["nango_trigger"] },
        { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
      ),
    ).rejects.toThrow(/nango_trigger is outside the analyst catalogue/);
    expect(create).not.toHaveBeenCalled();
  });

  // DEF-WE-1 handled the orphan by validating the object id before the write. The register API takes the tenant's
  // local name and derives the org-scoped object id here, from the authenticated org — callers never type an internal
  // ZITADEL org id. A bare registration is therefore valid *and* still writes a scoped row and tuple.
  it("scopes a tenant-local slug before inserting anything", async () => {
    const create = vi.fn(async (input: { slug: string }) => ({
      id: "agent-1",
      orgId: "org-1",
      slug: input.slug,
      label: "probe",
      ownerUserId: "user-alice",
      allowedTools: [],
      createdAt: new Date(),
    }));
    const registry = registryWith(create);

    await registry.register(
      "org-1",
      { slug: "probe", agentType: "site_builder" },
      { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", slug: "org-1:probe", label: "probe" }),
    );
  });

  it("refuses a slug scoped to another org, so a registration cannot write another tenant's tuple", async () => {
    const create = vi.fn();
    const registry = registryWith(create);

    await expect(
      registry.register(
        "org-1",
        { slug: "org-2:copy-assistant" },
        { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
      ),
    ).rejects.toThrow(/scoped to your organization/);
    expect(create).not.toHaveBeenCalled();
  });

  it("stores the normalized org-scoped slug the tuple is granted on", async () => {
    const create = vi.fn(async (input: { slug: string }) => ({
      id: "agent-1",
      orgId: "org-1",
      slug: input.slug,
      label: input.slug,
      ownerUserId: "user-alice",
      allowedTools: [],
      createdAt: new Date(),
    }));
    const registry = registryWith(create);

    // Uppercase is normalized once, before the write, so the row and the Keto id cannot differ.
    await registry.register(
      "ORG-1",
      { slug: "  ORG-1:Copy-Assistant " },
      { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "ORG-1", slug: "org-1:copy-assistant" }),
    );
  });

  it("removes the row when the owner tuple cannot be written", async () => {
    const create = vi.fn(async () => ({
      id: "agent-1",
      orgId: "org-1",
      slug: SCOPED,
      label: "Landing helper",
      ownerUserId: "user-alice",
      allowedTools: [],
      createdAt: new Date(),
    }));
    const deleteRow = vi.fn(async () => {});
    const registry = createAgentRegistryService({
      provisioner: fakeProvisioner,
      storage: {
        create,
        list: vi.fn(),
        findById: vi.fn(),
        findBySlug: vi.fn(),
        delete: deleteRow,
      } as never,
      authorization: {
        check: vi.fn(),
        grant: vi.fn(async () => {
          throw new Error("Keto grant failed: 503");
        }),
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(),
        listDirectUserPublishers: vi.fn(),
        listRelationTuples: vi.fn(async () => []),
      },
      resolveCreatorPermissions: vi.fn(async () => [PERMISSIONS.CONTENT_DRAFT_WRITE]),
    });

    await expect(
      registry.register(
        "org-1",
        { slug: SCOPED },
        { userId: "user-alice", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
      ),
    ).rejects.toThrow(/Keto grant failed/);
    expect(deleteRow).toHaveBeenCalledWith("org-1", "agent-1");
  });

  it("defaults a typed agent's tools to its catalogue, not the global set", async () => {
    const create = vi.fn(async (input: { allowedTools: string[] }) => ({
      id: "agent-1",
      orgId: "org-1",
      slug: "org-1:site-builder",
      label: "Site builder",
      ownerUserId: "user-alice",
      allowedTools: input.allowedTools,
      agentType: "site_builder",
      createdAt: new Date(),
    }));
    const registry = registryWith(create);

    await registry.register(
      "org-1",
      { slug: "org-1:site-builder", agentType: "site_builder" },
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

  it("does not mint workflows:draft for a creator who does not hold it", async () => {
    // D-019: the minting intersection is the second gate. A creator with content drafting (or runtime:define) but no
    // workflows:draft cannot hand that capability to an agent token, even when the request asks for it.
    const storage = {
      create: vi.fn(),
      list: vi.fn(),
      findById: vi.fn(async () => ({
        id: "agent-1",
        orgId: "org-1",
        slug: SCOPED,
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
        check: vi.fn(),
        grant: vi.fn(),
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(),
        listDirectUserPublishers: vi.fn(),
        listRelationTuples: vi.fn(async () => []),
      },
      resolveCreatorPermissions: vi.fn(async () => [
        PERMISSIONS.CONTENT_DRAFT_WRITE,
        PERMISSIONS.RUNTIME_DEFINE,
      ]),
    });

    await expect(
      registry.mintToken(
        "org-1",
        "agent-1",
        {
          userId: "user-alice",
          userToken: "token",
          permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.RUNTIME_DEFINE],
        },
        [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_DEFINE],
      ),
    ).rejects.toThrow(/no delegated permissions/);
  });

  it("mints workflows:draft when both the creator and the agent grant include it", async () => {
    // The positive half of the minting policy: a creator holding the draft key may delegate it, and the request's
    // allowlist keeps the grant to agent-holdable keys. The exchange is deliberately not reached in this unit test.
    vi.stubEnv("ZITADEL_PROJECT_ID", "");
    vi.stubEnv("ZITADEL_AGENT_CLIENT_ID", "");
    vi.stubEnv("ZITADEL_AGENT_CLIENT_SECRET", "");
    try {
      const storage = {
        create: vi.fn(),
        list: vi.fn(),
        findById: vi.fn(async () => ({
          id: "agent-2",
          orgId: "org-1",
          slug: SCOPED,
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
          check: vi.fn(),
          grant: vi.fn(),
          revoke: vi.fn(),
          listDirectUserEditors: vi.fn(),
          listDirectUserPublishers: vi.fn(),
          listRelationTuples: vi.fn(async () => []),
        },
        resolveCreatorPermissions: vi.fn(async () => [PERMISSIONS.WORKFLOWS_DRAFT]),
      });

      await expect(
        registry.mintToken(
          "org-1",
          "agent-2",
          {
            userId: "user-alice",
            userToken: "token",
            permissions: [PERMISSIONS.WORKFLOWS_DRAFT],
          },
          [PERMISSIONS.WORKFLOWS_DRAFT],
        ),
      ).rejects.toThrow(/ZITADEL agent exchange is not configured/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
