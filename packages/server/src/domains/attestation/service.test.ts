import { describe, expect, it } from "vitest";
import { canonicalizeJson, sha256Hex } from "./canonical";
import type {
  NewReleaseAttestation,
  ReleaseAttestationRecord,
  ReleaseAttestationStore,
} from "./ports";
import { createReleaseAttestationService } from "./service";
import { createOrgSigningKey, createStaticSigner, verifyPayloadSignature } from "./signing";
import { statementBytes, statementDigest } from "./statement";

/**
 * In-memory store with the same contract as the Postgres adapter: one writer at a time per org, and
 * the previous row is what the chain is built on.
 */
function createMemoryStore(): ReleaseAttestationStore & { rows: ReleaseAttestationRecord[] } {
  const rows: ReleaseAttestationRecord[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  const findLatest = async (orgId: string) => {
    const forOrg = rows.filter((row) => row.orgId === orgId);
    return forOrg.length > 0 ? forOrg[forOrg.length - 1] : null;
  };

  return {
    rows,
    findLatest,
    async findByReleaseAndKind(orgId, releaseId, kind) {
      return (
        rows.find(
          (row) => row.orgId === orgId && row.releaseId === releaseId && row.kind === kind,
        ) ?? null
      );
    },
    async listByRelease(orgId, releaseId) {
      return rows.filter((row) => row.orgId === orgId && row.releaseId === releaseId);
    },
    async appendChained(
      orgId,
      build: (previous: ReleaseAttestationRecord | null) => Promise<NewReleaseAttestation>,
    ) {
      const run = queue.then(async () => {
        const previous = await findLatest(orgId);
        const next = await build(previous);
        const row: ReleaseAttestationRecord = { ...next, id: crypto.randomUUID() };
        rows.push(row);
        return row;
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

const RELEASE = "11111111-1111-4111-8111-111111111111";
const RELEASE_2 = "22222222-2222-4222-8222-222222222222";
const ARTIFACTS = [
  { kind: "client_bundle", ref: "r2://bundles/42.tar.gz", digest: "sha256:9f2c00" },
  { kind: "server_image", ref: "ghcr.io/noname/server:1.4.0", digest: "41ab00" },
  { kind: "config", ref: "r2://config/42.json", digest: "e8a100" },
];

function fixedClock(times: string[]): () => Date {
  let index = 0;
  return () => new Date(times[Math.min(index++, times.length - 1)]);
}

describe("release attestation service — build", () => {
  it("binds every artifact digest into the statement, sorted by kind", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store, fixedClock(["2026-11-20T18:04:11Z"]));

    const attestation = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    expect(attestation.kind).toBe("build");
    expect(attestation.sequence).toBe(1);
    expect(attestation.previousDigest).toBeNull();

    const subject = attestation.payload.subject as Array<{
      name: string;
      digest: { sha256: string };
    }>;
    expect(subject.map((entry) => entry.name)).toEqual(["client_bundle", "config", "server_image"]);
    // "sha256:" prefixes are normalised away; a digest is a digest.
    expect(subject[0].digest.sha256).toBe("9f2c00");
    expect(subject[2].digest.sha256).toBe("41ab00");
  });

  it("produces a payload digest that re-derives from the stored statement", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store, fixedClock(["2026-11-20T18:04:11Z"]));

    const attestation = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    const recomputed = statementDigest("build", attestation.payload);
    expect(recomputed).toBe(attestation.payloadDigest);
    expect(canonicalizeJson(attestation.payload)).toContain('"subject"');
  });

  it("is idempotent per release (retries do not fork the chain)", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store, fixedClock(["2026-11-20T18:04:11Z"]));

    const first = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });
    const second = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    expect(second.id).toBe(first.id);
    expect(store.rows).toHaveLength(1);
  });

  it("chains releases within an org and isolates orgs from each other", async () => {
    const store = createMemoryStore();
    const clock = fixedClock([
      "2026-11-20T18:04:11Z",
      "2026-11-20T18:09:00Z",
      "2026-11-20T18:20:00Z",
    ]);
    const service = createReleaseAttestationService(store, clock);

    const first = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });
    const second = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE_2,
      platformVersion: "1.4.1",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });
    const otherOrg = await service.recordBuild({
      orgId: "org-b",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:bob",
    });

    expect(second.sequence).toBe(2);
    expect(second.previousDigest).toBe(first.payloadDigest);
    expect(otherOrg.sequence).toBe(1);
    expect(otherOrg.previousDigest).toBeNull();
  });
});

describe("release attestation service — approval", () => {
  it("refuses to approve a release that has no build attestation", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store);

    await expect(
      service.recordApproval({
        orgId: "org-a",
        releaseId: RELEASE,
        verdict: { status: "pass" },
        actorId: "user:alice",
      }),
    ).rejects.toThrow(/no build attestation/);

    expect(store.rows).toHaveLength(0);
  });

  it("binds the approval to the exact build digest and records the verdict", async () => {
    const store = createMemoryStore();
    const clock = fixedClock(["2026-11-20T18:04:11Z", "2026-11-20T18:30:00Z"]);
    const service = createReleaseAttestationService(store, clock);

    const build = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    const approval = await service.recordApproval({
      orgId: "org-a",
      releaseId: RELEASE,
      tenantOrgId: "org-tenant-x",
      verdict: {
        status: "unverified",
        runId: "run-77",
        checksVersion: "2026-11-14",
        reason: "unverified_checks",
      },
      actorId: "user:carol",
      target: { kind: "channel", name: "early" },
    });

    expect(approval.kind).toBe("approval");
    expect(approval.sequence).toBe(2);
    expect(approval.subjectOfDigest).toBe(build.payloadDigest);
    expect(approval.verdictStatus).toBe("unverified");
    expect(approval.verdictRunId).toBe("run-77");
    expect(approval.actorId).toBe("user:carol");

    const subject = approval.payload.subject as Array<{ name: string; digest: { sha256: string } }>;
    expect(subject).toEqual([{ name: "release_build", digest: { sha256: build.payloadDigest } }]);

    // A platform release promoted into a tenant must name the tenant, or the record cannot say who was at stake.
    expect((approval.payload.predicate as { tenant: string | null }).tenant).toBe("org-tenant-x");

    expect(approval.payloadDigest).toBe(statementDigest("approval", approval.payload));
  });

  it("keeps the honest case: an unverified verdict survives into the record instead of being upgraded", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store);

    await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });
    const approval = await service.recordApproval({
      orgId: "org-a",
      releaseId: RELEASE,
      verdict: { status: "unverified", reason: "checks_version_mismatch" },
      actorId: "user:carol",
    });

    expect(approval.verdictStatus).toBe("unverified");
    expect((approval.payload.predicate as { verdict: { status: string } }).verdict.status).toBe(
      "unverified",
    );
  });
});

describe("tamper detection primitive", () => {
  it("changing any covered field changes the digest", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store, fixedClock(["2026-11-20T18:04:11Z"]));

    const attestation = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    const tampered = structuredClone(attestation.payload);
    const predicate = tampered.predicate as { artifacts: Array<{ digest: string }> };
    predicate.artifacts[0].digest = "000000";

    expect(statementDigest("build", tampered)).not.toBe(attestation.payloadDigest);
    // Domain separation: the signed digest is not the plain hash of the same bytes, so a digest of one
    // attestation kind can never be passed off as another kind over identical content.
    expect(sha256Hex(canonicalizeJson(tampered))).not.toBe(statementDigest("build", tampered));
  });
});

describe("signed attestations (P6)", () => {
  async function signedService() {
    const key = await createOrgSigningKey(new Date("2026-11-20T00:00:00Z"));
    const store = createMemoryStore();
    const service = createReleaseAttestationService(
      store,
      fixedClock(["2026-11-20T18:04:11Z", "2026-11-20T18:30:00Z"]),
      createStaticSigner(key),
    );
    return { key, store, service };
  }

  it("signs the exact canonical bytes and records the key id and public key", async () => {
    const { key, service } = await signedService();

    const build = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    expect(build.signingKeyId).toBe(key.keyId);
    expect(build.signingPublicKey).toBe(key.publicKeySpki);
    expect(build.signature).toBeTruthy();

    // The signature covers statementBytes(payload) — the same function the export uses for the bundle.
    expect(
      await verifyPayloadSignature({
        payload: statementBytes(build.payload),
        signature: build.signature ?? "",
        publicKeySpki: build.signingPublicKey ?? "",
      }),
    ).toBe(true);
  });

  it("signs approvals too, so both records carry provenance", async () => {
    const { service } = await signedService();

    const build = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });
    const approval = await service.recordApproval({
      orgId: "org-a",
      releaseId: RELEASE,
      verdict: { status: "pass" },
      actorId: "user:carol",
    });

    expect(approval.subjectOfDigest).toBe(build.payloadDigest);
    expect(
      await verifyPayloadSignature({
        payload: statementBytes(approval.payload),
        signature: approval.signature ?? "",
        publicKeySpki: approval.signingPublicKey ?? "",
      }),
    ).toBe(true);
  });

  it("stays unsigned, and says so, when no signer is configured", async () => {
    const store = createMemoryStore();
    const service = createReleaseAttestationService(store);

    const build = await service.recordBuild({
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    });

    expect(build.signature).toBeNull();
    expect(build.signingKeyId).toBeNull();
    expect(build.signingPublicKey).toBeNull();
  });

  it("does not sign a retried build twice (idempotency keeps the original signature)", async () => {
    const { service } = await signedService();
    const input = {
      orgId: "org-a",
      releaseId: RELEASE,
      platformVersion: "1.4.0",
      checksVersion: "2026-11-14",
      artifacts: ARTIFACTS,
      createdBy: "user:alice",
    };

    const first = await service.recordBuild(input);
    const second = await service.recordBuild(input);

    expect(second.signature).toBe(first.signature);
  });
});
