import type { Database } from "../../drizzle";
import { createReleaseAttestationPostgresStore } from "./adapters/postgres";
import { createAttestationRoutes } from "./api";
import type { ReleaseAttestationService, ReleaseAttestationStore } from "./ports";
import { createReleaseAttestationService } from "./service";
import type { AttestationSigner } from "./signing";

export {
  type BundleEnvelope,
  envelopeFor,
  RECORD_BUNDLE,
  renderRecordBundle,
} from "./bundle";
export { canonicalizeJson, digestOf, RELEASE_MANIFEST_DOMAIN, sha256Hex } from "./canonical";
export type {
  AttestationKind,
  NewReleaseAttestation,
  RecordApprovalInput,
  RecordBuildInput,
  ReleaseAttestationRecord,
  ReleaseAttestationService,
  ReleaseAttestationStore,
} from "./ports";
export { releaseAttestationKind, releaseAttestations } from "./schema";
export {
  type AttestationSignature,
  type AttestationSigner,
  createOrgSigningKey,
  createStaticSigner,
  createVaultSigner,
  DSSE_PAYLOAD_TYPE,
  dssePae,
  type OrgSigningKey,
  SIGNING_ALGORITHM,
  signPayload,
  type VaultSigningConfig,
  vaultSigningConfigFromEnv,
  verifyPayloadSignature,
} from "./signing";
export {
  APPROVAL_DOMAIN,
  type ApprovalStatementInput,
  type AttestationArtifact,
  type BuildStatementInput,
  buildApprovalStatement,
  buildBuildStatement,
  IN_TOTO_STATEMENT_TYPE,
  RELEASE_APPROVAL_PREDICATE,
  RELEASE_BUILD_PREDICATE,
  RELEASE_BUILDER_ID,
  statementBytes,
  statementDigest,
  stripDigestPrefix,
} from "./statement";

/**
 * Attestation domain factory.
 *
 * `store` is injectable so the chain rules are tested without Postgres; `signer` is injectable so the
 * signing path is tested without Vault. Production passes the database and, when Vault is configured, the
 * per-org signer.
 */
export function createAttestationDomain(deps: {
  db: Database;
  store?: ReleaseAttestationStore;
  signer?: AttestationSigner;
  now?: () => Date;
}): { service: ReleaseAttestationService; routes: ReturnType<typeof createAttestationRoutes> } {
  const store = deps.store ?? createReleaseAttestationPostgresStore(deps.db);
  const service = createReleaseAttestationService(store, deps.now, deps.signer);
  return { service, routes: createAttestationRoutes(service) };
}
