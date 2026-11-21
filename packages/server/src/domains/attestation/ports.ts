import type { AttestationArtifact, AttestationKind } from "./statement";

export type { AttestationKind };

export type ReleaseAttestationRecord = {
  id: string;
  orgId: string;
  releaseId: string;
  kind: AttestationKind;
  sequence: number;
  payload: Record<string, unknown>;
  payloadDigest: string;
  previousDigest: string | null;
  subjectOfDigest: string | null;
  verdictStatus: string | null;
  verdictRunId: string | null;
  checksVersion: string | null;
  actorId: string;
  /** Base64 DSSE signature over the canonical payload; null when unsigned. */
  signature: string | null;
  signingKeyId: string | null;
  /** Base64 SPKI public key that verifies `signature`. */
  signingPublicKey: string | null;
  createdAt: Date;
};

export type NewReleaseAttestation = Omit<ReleaseAttestationRecord, "id">;

export type RecordBuildInput = {
  orgId: string;
  releaseId: string;
  platformVersion: string;
  checksVersion: string;
  artifacts: readonly AttestationArtifact[];
  createdBy: string;
};

export type RecordApprovalInput = {
  /** The org that owns the release — the chain the approval is appended to. */
  orgId: string;
  releaseId: string;
  verdict: {
    status: "pass" | "block" | "unverified" | "missing";
    runId?: string;
    checksVersion?: string;
    reason?: string;
  };
  actorId: string;
  /** Set when a platform-owned release is promoted into a tenant: which tenant is at stake. */
  tenantOrgId?: string;
  target?: { kind: "channel" | "tenant" | "environment"; name: string };
};

export interface ReleaseAttestationStore {
  findLatest(orgId: string): Promise<ReleaseAttestationRecord | null>;
  findByReleaseAndKind(
    orgId: string,
    releaseId: string,
    kind: AttestationKind,
  ): Promise<ReleaseAttestationRecord | null>;
  listByRelease(orgId: string, releaseId: string): Promise<ReleaseAttestationRecord[]>;
  /**
   * The only way a row is written.
   *
   * Runs `build` with the current chain head inside a per-org lock, then inserts what it returns. The
   * lock is what makes "read previous → assign sequence → insert" atomic; without it two releases
   * created at once would both chain to the same predecessor and the chain would fork.
   */
  appendChained(
    orgId: string,
    build: (previous: ReleaseAttestationRecord | null) => Promise<NewReleaseAttestation>,
  ): Promise<ReleaseAttestationRecord>;
}

export interface ReleaseAttestationService {
  /** Idempotent per release: an existing build attestation is returned rather than duplicated. */
  recordBuild(input: RecordBuildInput): Promise<ReleaseAttestationRecord>;
  /** Refuses when there is no build attestation to approve — you cannot sign off on an unknown build. */
  recordApproval(input: RecordApprovalInput): Promise<ReleaseAttestationRecord>;
  list(orgId: string, releaseId: string): Promise<ReleaseAttestationRecord[]>;
}
