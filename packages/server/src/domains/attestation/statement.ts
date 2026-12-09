import { canonicalizeJson, digestOf, RELEASE_MANIFEST_DOMAIN } from "./canonical";

/**
 * Release attestations, in the in-toto statement shape (SLSA attestation model).
 *
 * Two kinds, because an aggregate builds a release and a human approves it at different times:
 *
 *   build     — what shipped: artifact digests, versions, who/what created it
 *   approval  — who accepted that exact build, when, and the gate verdict they saw
 *
 * The approval's `subject` is the build's digest, so the two signatures form a chain of custody:
 * editing either one breaks the other. Nothing here touches the database — this module is the format,
 * and any verifier must be able to reproduce these bytes without importing server code.
 */

export type AttestationKind = "build" | "approval";

export type AttestationArtifact = {
  kind: string;
  ref: string;
  digest: string;
};

export const RELEASE_BUILD_PREDICATE = "https://noname.dev/attestation/release-build/v1";
export const RELEASE_APPROVAL_PREDICATE = "https://noname.dev/attestation/release-approval/v1";
export const RELEASE_BUILDER_ID = "https://noname.dev/builder/release-api/v1";
export const IN_TOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1";

export const APPROVAL_DOMAIN = "noname/release-approval/v1\n";

export type BuildStatementInput = {
  orgId: string;
  releaseId: string;
  /** Position in the org's attestation chain; 1-based. */
  sequence: number;
  platformVersion: string;
  checksVersion: string;
  artifacts: readonly AttestationArtifact[];
  createdBy: string;
  /** ISO-8601 UTC. Passed in rather than read from the clock, so the bytes are reproducible in tests. */
  createdAt: string;
  /** Digest of the previous attestation in this org's chain, null for the first. */
  previousDigest: string | null;
};

export type ApprovalStatementInput = {
  orgId: string;
  releaseId: string;
  sequence: number;
  /** Digest of the build attestation being approved. */
  buildDigest: string;
  verdict: {
    status: "pass" | "block" | "unverified" | "missing";
    runId?: string;
    checksVersion?: string;
    reason?: string;
  };
  actorId: string;
  approvedAt: string;
  /**
   * The tenant this release is being promoted into, when it differs from the release's owner. A platform
   * release is approved once per tenant, and the record has to say which tenant is at stake.
   */
  tenantOrgId?: string;
  /** Where the release was moved to, if the approval came from a pointer/channel move. */
  target?: { kind: "channel" | "tenant" | "environment"; name: string };
  previousDigest: string | null;
};

/** Storage stores `sha256:abc…` in some places and bare hex in others; statements always carry bare hex. */
export function stripDigestPrefix(digest: string): string {
  const trimmed = digest.trim();
  return trimmed.startsWith("sha256:") ? trimmed.slice("sha256:".length) : trimmed;
}

export function buildBuildStatement(input: BuildStatementInput): Record<string, unknown> {
  // Sorted by kind so two builds of the same artifacts always produce the same bytes, regardless of
  // input order. A release allows one artifact per kind, so this is a total order.
  const artifacts = [...input.artifacts].sort((a, b) =>
    a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0,
  );

  return {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: artifacts.map((artifact) => ({
      name: artifact.kind,
      digest: { sha256: stripDigestPrefix(artifact.digest) },
    })),
    predicateType: RELEASE_BUILD_PREDICATE,
    predicate: {
      releaseId: input.releaseId,
      orgId: input.orgId,
      sequence: input.sequence,
      platformVersion: input.platformVersion,
      checksVersion: input.checksVersion,
      artifacts: artifacts.map((artifact) => ({
        kind: artifact.kind,
        ref: artifact.ref,
        digest: stripDigestPrefix(artifact.digest),
      })),
      builder: { id: RELEASE_BUILDER_ID, version: input.platformVersion },
      createdBy: input.createdBy,
      createdAt: input.createdAt,
      previous: input.previousDigest ? { digest: input.previousDigest } : null,
    },
  };
}

export function buildApprovalStatement(input: ApprovalStatementInput): Record<string, unknown> {
  // Undefined members are omitted rather than emitted: canonical JSON rejects `undefined`, and an
  // explicit null would read as "checked and absent" instead of "not applicable".
  const verdict: Record<string, unknown> = { status: input.verdict.status };
  if (input.verdict.runId !== undefined) verdict.runId = input.verdict.runId;
  if (input.verdict.checksVersion !== undefined)
    verdict.checksVersion = input.verdict.checksVersion;
  if (input.verdict.reason !== undefined) verdict.reason = input.verdict.reason;

  return {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: [{ name: "release_build", digest: { sha256: stripDigestPrefix(input.buildDigest) } }],
    predicateType: RELEASE_APPROVAL_PREDICATE,
    predicate: {
      releaseId: input.releaseId,
      orgId: input.orgId,
      sequence: input.sequence,
      tenant: input.tenantOrgId ?? null,
      verdict,
      actor: input.actorId,
      approvedAt: input.approvedAt,
      target: input.target ? { kind: input.target.kind, name: input.target.name } : null,
      previous: input.previousDigest ? { digest: input.previousDigest } : null,
    },
  };
}

/**
 * The digest that gets signed. Domain-separated per kind so a build digest can never be mistaken for
 * an approval digest, even though both are SHA-256 over canonical JSON.
 */
export function statementDigest(kind: AttestationKind, statement: Record<string, unknown>): string {
  return digestOf(statement, kind === "build" ? RELEASE_MANIFEST_DOMAIN : APPROVAL_DOMAIN);
}

/**
 * The exact bytes that are signed and exported.
 *
 * One function, deliberately: a signer that serialises differently from the exporter produces signatures
 * that verify in tests and fail in a customer's container. Everything that needs the bytes calls this.
 */
export function statementBytes(statement: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(canonicalizeJson(statement));
}
