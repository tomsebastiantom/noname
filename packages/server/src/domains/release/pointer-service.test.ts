import { describe, expect, it } from "vitest";
import { ConflictError, NotFoundError } from "../../shared/domain-error";
import { runWithRequestContext } from "../../shared/request-context";
import type { EvidenceAuditInput, EvidenceService } from "../evidence/ports";
import { createReleasePointerService } from "./pointer-service";
import type {
  ChannelStore,
  PointerStore,
  ReleaseDTO,
  ReleaseService,
  ReleaseState,
  TenantReleasePointerDTO,
} from "./ports";

const emptyChannels = {
  async get() {
    return null;
  },
  async list() {
    return [];
  },
  async set() {
    throw new Error("not used");
  },
} as unknown as ChannelStore;

function release(id: string, state: ReleaseState, withBundle = true): ReleaseDTO {
  const now = new Date();
  return {
    id,
    orgId: "org-1",
    platformVersion: "v1",
    checksVersion: "c1",
    state,
    createdBy: "tom",
    createdAt: now,
    updatedAt: now,
    artifacts: withBundle
      ? [
          {
            id: `a-${id}`,
            releaseId: id,
            kind: "client_bundle",
            ref: `tenants/org-1/releases/${id}/remoteEntry.js`,
            digest: `sha256:${id}`,
            createdAt: now,
          },
        ]
      : [],
  };
}

function fixtures(releasesById: Map<string, ReleaseDTO>) {
  const rows = new Map<string, TenantReleasePointerDTO>();
  const store: PointerStore = {
    async get(orgId) {
      return rows.get(orgId) ?? null;
    },
    async set(orgId, releaseId, previousReleaseId, updatedBy) {
      const row: TenantReleasePointerDTO = {
        orgId,
        releaseId,
        previousReleaseId,
        channel: null,
        updatedBy,
        updatedAt: new Date(),
      };
      rows.set(orgId, row);
      return row;
    },
  };

  /**
   * Mirrors the Postgres adapter: `get` is org-scoped (`findById` filters by `orgId`), `getAnyOrg` is not.
   * The fake has to enforce that, otherwise "tenant-scoped promote refuses a foreign release" passes for the wrong
   * reason — it would only prove that *some* lookup happened.
   */
  const releases = {
    async get(orgId, id) {
      const found = releasesById.get(id);
      if (!found || found.orgId !== orgId) throw new NotFoundError("Release", id);
      return found;
    },
    async getAnyOrg(id) {
      const found = releasesById.get(id);
      if (!found) throw new NotFoundError("Release", id);
      return found;
    },
  } as unknown as ReleaseService;

  const recorded: EvidenceAuditInput[] = [];
  const evidence = {
    async audit(input: EvidenceAuditInput) {
      recorded.push(input);
      return { ...input, id: `ev-${recorded.length}`, recordedAt: new Date() };
    },
  } as unknown as EvidenceService;

  return { store, releases, evidence, recorded };
}

describe("tenant release pointer", () => {
  it("promotes a ready release and records one move", async () => {
    const { store, releases, evidence, recorded } = fixtures(
      new Map([["r_1", release("r_1", "ready")]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    const row = await pointer.promote("org-1", "r_1", "tom");

    expect(row).toMatchObject({ releaseId: "r_1", previousReleaseId: null, updatedBy: "tom" });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: "platform.release.tenant_promoted",
      subjectId: "org-1",
      actorType: "user",
      actorId: "tom",
      metadata: { from: null, to: "r_1", releaseId: "r_1", rollback: false },
    });
  });

  it("attaches the active request id to the audit row", async () => {
    const { store, releases, evidence, recorded } = fixtures(
      new Map([["r_1", release("r_1", "ready")]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await runWithRequestContext("req-test-12345678", () => pointer.promote("org-1", "r_1", "tom"));

    expect(recorded[0]?.metadata).toMatchObject({ requestId: "req-test-12345678" });
  });

  it("refuses a release that is not ready", async () => {
    const { store, releases, evidence, recorded } = fixtures(
      new Map([["r_1", release("r_1", "building")]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await expect(pointer.promote("org-1", "r_1", "tom")).rejects.toBeInstanceOf(ConflictError);
    expect(recorded).toHaveLength(0);
    expect(await store.get("org-1")).toBeNull();
  });

  it("is a no-op when the release is already pointed at", async () => {
    const { store, releases, evidence, recorded } = fixtures(
      new Map([["r_1", release("r_1", "ready")]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await pointer.promote("org-1", "r_1", "tom");
    const again = await pointer.promote("org-1", "r_1", "tom");

    expect(again.releaseId).toBe("r_1");
    expect(recorded).toHaveLength(1);
  });

  it("keeps the old release as previous and rolls back", async () => {
    const { store, releases, evidence } = fixtures(
      new Map([
        ["r_1", release("r_1", "ready")],
        ["r_2", release("r_2", "ready")],
      ]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await pointer.promote("org-1", "r_1", "tom");
    const second = await pointer.promote("org-1", "r_2", "tom");
    expect(second).toMatchObject({ releaseId: "r_2", previousReleaseId: "r_1" });

    const back = await pointer.rollback("org-1", "tom");
    expect(back).toMatchObject({ releaseId: "r_1", previousReleaseId: "r_2" });
  });

  it("refuses rollback with no previous release", async () => {
    const { store, releases, evidence } = fixtures(new Map([["r_1", release("r_1", "ready")]]));
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await pointer.promote("org-1", "r_1", "tom");
    await expect(pointer.rollback("org-1", "tom")).rejects.toBeInstanceOf(ConflictError);
  });

  it("projects the client bundle URL from the release artifact", async () => {
    const { store, releases, evidence } = fixtures(new Map([["r_1", release("r_1", "ready")]]));
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);
    await pointer.promote("org-1", "r_1", "tom");

    expect(await pointer.clientBundle("org-1")).toEqual({
      releaseId: "r_1",
      url: "tenants/org-1/releases/r_1/remoteEntry.js",
      hash: "sha256:r_1",
      version: "r_1",
      platformVersion: "v1",
    });
  });

  it("returns null with no pointer or no client bundle", async () => {
    const { store, releases, evidence } = fixtures(
      new Map([
        ["r_1", release("r_1", "ready")],
        ["r_2", release("r_2", "ready", false)],
      ]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    expect(await pointer.clientBundle("org-1")).toBeNull();
    await pointer.promote("org-1", "r_2", "tom");
    expect(await pointer.clientBundle("org-1")).toBeNull();
  });
});

/**
 * Regression: a wave release is owned by the **platform** org, so the tenant-scoped lookup returned
 * "Release not found" and no platform promotion could succeed. See docs/2026-11-12/WAVE-WRITE-PATH.md.
 */
describe("platform-owned release promotion", () => {
  const platformRelease = () => ({ ...release("r_platform", "ready"), orgId: "platform-org" });

  it("resolves the release across orgs when the platform org is named", async () => {
    const { store, releases, evidence, recorded } = fixtures(
      new Map([["r_platform", platformRelease()]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    const row = await pointer.promote("tenant-a", "r_platform", "operator", {
      platformOrgId: "platform-org",
      actorType: "service",
    });

    expect(row).toMatchObject({ orgId: "tenant-a", releaseId: "r_platform" });
    expect(recorded[0]).toMatchObject({
      orgId: "tenant-a",
      action: "platform.release.tenant_promoted",
      actorType: "service",
      actorId: "operator",
    });
  });

  it("refuses a release that belongs to a different org than the one named", async () => {
    const { store, releases, evidence } = fixtures(
      new Map([["r_platform", { ...release("r_platform", "ready"), orgId: "someone-else" }]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await expect(
      pointer.promote("tenant-a", "r_platform", "operator", { platformOrgId: "platform-org" }),
    ).rejects.toThrow(/not found/i);
    expect(await store.get("tenant-a")).toBeNull();
  });

  it("keeps the tenant-scoped rule when no platform org is named", async () => {
    const { store, releases, evidence } = fixtures(new Map([["r_platform", platformRelease()]]));
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    // The fixture's `get` is org-scoped, so this only passes if `promote` really used the tenant-scoped lookup:
    // the release exists, but not for `tenant-a`.
    await expect(pointer.promote("tenant-a", "r_platform", "tom")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await store.get("tenant-a")).toBeNull();
  });

  it("projects the bundle for a tenant pointing at a platform-owned release", async () => {
    // Same regression, on the read path: the pointer row is valid, but the release belongs to the
    // platform org, so the org-scoped lookup missed it and the tenant silently lost `private`.
    const { store, releases, evidence } = fixtures(
      new Map([["r_platform", platformRelease()]]),
    );
    const pointer = createReleasePointerService(store, emptyChannels, releases, evidence);

    await pointer.promote("tenant-a", "r_platform", "operator", {
      platformOrgId: "platform-org",
      actorType: "service",
    });

    expect(await pointer.clientBundle("tenant-a")).toEqual({
      releaseId: "r_platform",
      url: "tenants/org-1/releases/r_platform/remoteEntry.js",
      hash: "sha256:r_platform",
      version: "r_platform",
      platformVersion: "v1",
    });
  });
});
