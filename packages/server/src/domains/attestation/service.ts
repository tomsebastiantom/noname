import { ConflictError } from "../../kernel/errors/domain-error";
import type {
  NewReleaseAttestation,
  RecordApprovalInput,
  RecordBuildInput,
  ReleaseAttestationRecord,
  ReleaseAttestationService,
  ReleaseAttestationStore,
} from "./ports";
import type { AttestationSigner } from "./signing";
import {
  buildApprovalStatement,
  buildBuildStatement,
  statementBytes,
  statementDigest,
} from "./statement";

/**
 * Attestation rules, independent of storage.
 *
 * `now` is injected so a test can pin timestamps; production passes the default.
 * `signer` is optional: without it records are written unsigned, and the export says so (`signed: false`)
 * rather than implying a guarantee the deployment does not provide.
 */
export function createReleaseAttestationService(
  store: ReleaseAttestationStore,
  now: () => Date = () => new Date(),
  signer?: AttestationSigner,
): ReleaseAttestationService {
  async function recordBuild(input: RecordBuildInput): Promise<ReleaseAttestationRecord> {
    // Fast path: a release has exactly one build attestation, and callers retry (webhook, queue redelivery).
    const existing = await store.findByReleaseAndKind(input.orgId, input.releaseId, "build");
    if (existing) return existing;

    try {
      return await store.appendChained(input.orgId, async (previous) => {
        const sequence = (previous?.sequence ?? 0) + 1;
        const createdAt = now();
        const statement = buildBuildStatement({
          orgId: input.orgId,
          releaseId: input.releaseId,
          sequence,
          platformVersion: input.platformVersion,
          checksVersion: input.checksVersion,
          artifacts: input.artifacts,
          createdBy: input.createdBy,
          createdAt: createdAt.toISOString(),
          previousDigest: previous?.payloadDigest ?? null,
        });

        // Signed inside the chain lock because the bytes depend on `sequence` and `previous.digest`.
        // The signer caches the per-org key, so this is an in-memory operation after the first release.
        const signature = signer
          ? await signer.sign({ orgId: input.orgId, payload: statementBytes(statement) })
          : null;

        return {
          orgId: input.orgId,
          releaseId: input.releaseId,
          kind: "build",
          sequence,
          payload: statement,
          payloadDigest: statementDigest("build", statement),
          previousDigest: previous?.payloadDigest ?? null,
          subjectOfDigest: null,
          verdictStatus: null,
          verdictRunId: null,
          checksVersion: input.checksVersion,
          actorId: input.createdBy,
          signature: signature?.signature ?? null,
          signingKeyId: signature?.keyId ?? null,
          signingPublicKey: signature?.publicKey ?? null,
          createdAt,
        } satisfies NewReleaseAttestation;
      });
    } catch (error) {
      // A concurrent caller won the race between the check above and the insert. The unique index is
      // the real guarantee; treat the loser as an idempotent success rather than an error.
      const raced = await store.findByReleaseAndKind(input.orgId, input.releaseId, "build");
      if (raced) return raced;
      throw error;
    }
  }

  async function recordApproval(input: RecordApprovalInput): Promise<ReleaseAttestationRecord> {
    const build = await store.findByReleaseAndKind(input.orgId, input.releaseId, "build");
    if (!build) {
      throw new ConflictError(
        `Release ${input.releaseId} has no build attestation; an approval cannot bind to an unknown build`,
      );
    }

    return store.appendChained(input.orgId, async (previous) => {
      const sequence = (previous?.sequence ?? 0) + 1;
      const approvedAt = now();
      const statement = buildApprovalStatement({
        orgId: input.orgId,
        releaseId: input.releaseId,
        sequence,
        buildDigest: build.payloadDigest,
        verdict: input.verdict,
        actorId: input.actorId,
        approvedAt: approvedAt.toISOString(),
        ...(input.tenantOrgId ? { tenantOrgId: input.tenantOrgId } : {}),
        ...(input.target ? { target: input.target } : {}),
        previousDigest: previous?.payloadDigest ?? null,
      });

      const signature = signer
        ? await signer.sign({ orgId: input.orgId, payload: statementBytes(statement) })
        : null;

      return {
        orgId: input.orgId,
        releaseId: input.releaseId,
        kind: "approval",
        sequence,
        payload: statement,
        payloadDigest: statementDigest("approval", statement),
        previousDigest: previous?.payloadDigest ?? null,
        subjectOfDigest: build.payloadDigest,
        verdictStatus: input.verdict.status,
        verdictRunId: input.verdict.runId ?? null,
        checksVersion: input.verdict.checksVersion ?? build.checksVersion,
        actorId: input.actorId,
        signature: signature?.signature ?? null,
        signingKeyId: signature?.keyId ?? null,
        signingPublicKey: signature?.publicKey ?? null,
        createdAt: approvedAt,
      } satisfies NewReleaseAttestation;
    });
  }

  return {
    recordBuild,
    recordApproval,
    list: (orgId, releaseId) => store.listByRelease(orgId, releaseId),
  };
}
