import { describe, expect, it } from "vitest";
import {
  ConflictError,
  NotFoundError,
  StorageError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { createCursorCodec } from "../../kernel/http/pagination";
import { RELEASES_CURSOR_KIND, releaseListFingerprint } from "./pagination";
import type { CreateReleaseInput, ReleaseDTO, ReleaseState, ReleaseStore } from "./ports";
import { createReleaseService } from "./service";

function memoryStore() {
  const rows = new Map<string, ReleaseDTO>();
  let seq = 0;

  const store: ReleaseStore & { rows: Map<string, ReleaseDTO> } = {
    rows,
    async create(orgId, input: CreateReleaseInput, createdBy) {
      const now = new Date();
      const id = `r_${++seq}`;
      const release: ReleaseDTO = {
        id,
        orgId,
        platformVersion: input.platformVersion,
        checksVersion: input.checksVersion,
        state: "building",
        contractRelease: input.contractRelease,
        createdBy,
        createdAt: now,
        updatedAt: now,
        artifacts: input.artifacts.map((artifact, index) => ({
          ...artifact,
          id: `a_${seq}_${index}`,
          releaseId: id,
          createdAt: now,
        })),
      };
      rows.set(id, release);
      return release;
    },
    async findById(orgId, id) {
      const release = rows.get(id);
      return release && release.orgId === orgId ? release : null;
    },
    async findByIdAnyOrg(id) {
      return rows.get(id) ?? null;
    },
    async list(orgId) {
      return [...rows.values()].filter((release) => release.orgId === orgId);
    },
    async listPage(orgId, page) {
      return [...rows.values()]
        .filter((release) => release.orgId === orgId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
        .filter((release) => {
          if (!page.position) return true;
          const [at, id] = page.position;
          const stamp = release.createdAt.toISOString().replace(/\.(\d{3})Z$/, ".$1000");
          return stamp < at || (stamp === at && release.id.localeCompare(id) < 0);
        })
        .slice(0, page.limit + 1)
        .map((release) => ({
          ...release,
          cursorCreatedAt: release.createdAt.toISOString().replace(/\.(\d{3})Z$/, ".$1000"),
        }));
    },
    async updateState(orgId, id, state: ReleaseState) {
      const release = await store.findById(orgId, id);
      if (!release) throw new StorageError(`missing release ${id}`);
      const updated = { ...release, state, updatedAt: new Date() };
      rows.set(id, updated);
      return updated;
    },
    async delete(orgId, ids) {
      const removed = ids.filter((id) => rows.get(id)?.orgId === orgId);
      for (const id of removed) rows.delete(id);
      return removed;
    },
  };

  return store;
}

const validInput: CreateReleaseInput = {
  platformVersion: "v12",
  checksVersion: "9f2a1c",
  contractRelease: false,
  artifacts: [
    {
      kind: "client_bundle",
      ref: "tenants/org/releases/r_1/remoteEntry.js",
      digest: "sha256:3f3f3f3f",
    },
    { kind: "server_image", ref: "registry/api:r17", digest: "sha256:9c9c9c9c" },
    { kind: "migration_set", ref: "0042-0043", digest: "sha256:0a0a0a0a" },
  ],
};

describe("release service", () => {
  it("creates a building release with digest-bound artifacts", async () => {
    const store = memoryStore();
    const service = createReleaseService(store);

    const release = await service.create("org-1", validInput, "tom");

    expect(release).toMatchObject({
      orgId: "org-1",
      platformVersion: "v12",
      checksVersion: "9f2a1c",
      state: "building",
      createdBy: "tom",
    });
    expect(release.artifacts.map((artifact) => artifact.kind)).toEqual([
      "client_bundle",
      "server_image",
      "migration_set",
    ]);
  });

  it("rejects an empty artifact set", async () => {
    const service = createReleaseService(memoryStore());
    await expect(
      service.create("org-1", { ...validInput, artifacts: [] }, "tom"),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("records an explicit contract release and rejects a non-boolean acknowledgement", async () => {
    const service = createReleaseService(memoryStore());

    const release = await service.create("org-1", { ...validInput, contractRelease: true }, "tom");
    expect(release.contractRelease).toBe(true);
    await expect(
      service.create(
        "org-1",
        { ...validInput, contractRelease: "true" } as unknown as CreateReleaseInput,
        "tom",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects duplicate artifact kinds", async () => {
    const service = createReleaseService(memoryStore());
    await expect(
      service.create(
        "org-1",
        {
          ...validInput,
          artifacts: [
            { kind: "server_image", ref: "a", digest: "sha256:aaaaaaaa" },
            { kind: "server_image", ref: "b", digest: "sha256:bbbbbbbb" },
          ],
        },
        "tom",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects an artifact without a digest", async () => {
    const service = createReleaseService(memoryStore());
    await expect(
      service.create(
        "org-1",
        { ...validInput, artifacts: [{ kind: "client_bundle", ref: "x", digest: "" }] },
        "tom",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("moves building → ready once, then conflicts", async () => {
    const service = createReleaseService(memoryStore());
    const release = await service.create("org-1", validInput, "tom");

    const ready = await service.markReady("org-1", release.id);
    expect(ready.state).toBe("ready");

    await expect(service.markReady("org-1", release.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("does not resolve a release across orgs", async () => {
    const service = createReleaseService(memoryStore());
    const release = await service.create("org-1", validInput, "tom");

    await expect(service.get("org-2", release.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lists only the caller's org", async () => {
    const service = createReleaseService(memoryStore());
    await service.create("org-1", validInput, "tom");
    await service.create("org-2", validInput, "tom");

    expect(await service.list("org-1")).toHaveLength(1);
  });

  it("pages the tenant release list with an endpoint-bound cursor", async () => {
    const store = memoryStore();
    const codec = createCursorCodec({
      keys: [{ version: "test", secret: "r".repeat(32) }],
    });
    const service = createReleaseService(store, { cursorCodec: codec });
    await service.create("org-1", validInput, "tom");
    await service.create("org-1", validInput, "tom");

    const first = await service.listPage("org-1", { limit: 1, position: null });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toMatch(/^pc1\.test\./);

    const position = codec.decode(first.nextCursor ?? "", {
      kind: RELEASES_CURSOR_KIND,
      fingerprint: releaseListFingerprint(),
    }) as readonly [string, string];
    const second = await service.listPage("org-1", { limit: 1, position });
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    expect(second.nextCursor).toBeNull();
  });
});

describe("release attestation hook", () => {
  it("attests the release, with its artifacts, before the state transition", async () => {
    const store = memoryStore();
    const seen: Array<{ state: ReleaseState; artifactKinds: string[] }> = [];
    const service = createReleaseService(store, {
      attest: async (release) => {
        seen.push({
          state: release.state,
          artifactKinds: release.artifacts.map((artifact) => artifact.kind),
        });
      },
    });

    const release = await service.create("org-1", validInput, "tom");
    await service.markReady("org-1", release.id);

    // "building" at call time is the point: the record is written before the flag flips.
    expect(seen).toEqual([
      {
        state: "building",
        artifactKinds: ["client_bundle", "server_image", "migration_set"],
      },
    ]);
    expect(store.rows.get(release.id)?.state).toBe("ready");
  });

  it("leaves the release building when attestation fails", async () => {
    const store = memoryStore();
    const service = createReleaseService(store, {
      attest: async () => {
        throw new Error("attestation write failed");
      },
    });

    const release = await service.create("org-1", validInput, "tom");

    await expect(service.markReady("org-1", release.id)).rejects.toThrow(
      /attestation write failed/,
    );
    // No silent promotion without a record.
    expect(store.rows.get(release.id)?.state).toBe("building");
  });

  it("does not attest a release that cannot transition", async () => {
    let calls = 0;
    const service = createReleaseService(memoryStore(), {
      attest: async () => {
        calls += 1;
      },
    });

    const release = await service.create("org-1", validInput, "tom");
    await service.markReady("org-1", release.id);

    await expect(service.markReady("org-1", release.id)).rejects.toBeInstanceOf(ConflictError);
    expect(calls).toBe(1);
  });
});
