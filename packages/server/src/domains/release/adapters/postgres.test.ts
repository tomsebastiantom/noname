import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { releases } from "../schema";
import { createPostgresReleaseStore } from "./postgres";

function storeWithArtifactError(error: unknown) {
  const tx = {
    insert: (table: unknown) => ({
      values: () => ({
        returning: () =>
          table === releases ? Promise.resolve([{ id: "rel-1" }]) : Promise.reject(error),
      }),
    }),
  };
  const db = { transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as never;
  return createPostgresReleaseStore(db);
}

describe("createPostgresReleaseStore.create", () => {
  it("translates a duplicate (releaseId, kind) artifact into ConflictError", async () => {
    const store = storeWithArtifactError({ cause: { code: "23505" } });

    await expect(
      store.create(
        "org-1",
        {
          platformVersion: "1.0.0",
          checksVersion: "1",
          contractRelease: false,
          artifacts: [{ kind: "web", digest: "sha256:1", sizeBytes: 10 }],
        } as never,
        "actor-1",
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const store = storeWithArtifactError(driverError);

    await expect(
      store.create(
        "org-1",
        {
          platformVersion: "1.0.0",
          checksVersion: "1",
          contractRelease: false,
          artifacts: [{ kind: "web", digest: "sha256:1", sizeBytes: 10 }],
        } as never,
        "actor-1",
      ),
    ).rejects.toBe(driverError);
  });
});
