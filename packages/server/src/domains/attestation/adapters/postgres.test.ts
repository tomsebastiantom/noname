import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import type { NewReleaseAttestation } from "../ports";
import { createReleaseAttestationPostgresStore } from "./postgres";

const record: NewReleaseAttestation = {
  orgId: "org-1",
  releaseId: "rel-1",
  kind: "build",
  sequence: 1,
  payload: {},
  payloadDigest: "d",
  previousDigest: null,
  subjectOfDigest: "s",
  verdictStatus: "pass",
  verdictRunId: null,
  checksVersion: "1",
  actorId: "actor-1",
  signature: "sig",
  signingKeyId: "key-1",
  signingPublicKey: "pub",
  createdAt: new Date(),
};

function failingTransaction(insertError: unknown) {
  const tx = {
    execute: async () => undefined,
    select: () => ({
      from: () => ({
        where: () => ({ orderBy: () => ({ limit: async () => [] }) }),
      }),
    }),
    insert: () => ({
      values: () => ({ returning: () => Promise.reject(insertError) }),
    }),
  };
  return { transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as never;
}

describe("release attestation store", () => {
  it("translates a duplicate (orgId, sequence) into ConflictError", async () => {
    const store = createReleaseAttestationPostgresStore(
      failingTransaction({ cause: { code: "23505" } }),
    );

    await expect(store.appendChained("org-1", async () => record)).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const store = createReleaseAttestationPostgresStore(failingTransaction(driverError));

    await expect(store.appendChained("org-1", async () => record)).rejects.toBe(driverError);
  });
});
