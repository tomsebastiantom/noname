import type { Hono } from "hono";
import { createAttestationDomain, createVaultSigner } from "../domains/attestation";
import { createReleaseAttestationPostgresStore } from "../domains/attestation/adapters/postgres";
import type { Database } from "../drizzle";

type SigningConfig = Parameters<typeof createVaultSigner>[0];

/**
 * Composes and mounts the release attestation domain, returning it because composition records build and approval attestations from the release flow.
 *
 * Unsigned records are a deliberate degradation, not a failure: without Vault the domain still stores releases, and the warning says so once at boot.
 * Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function mountAttestationRoutes(
  app: Hono,
  options: { db: Database; signingConfig: SigningConfig | null },
): ReturnType<typeof createAttestationDomain> {
  if (!options.signingConfig) {
    console.warn(
      "[attestation] VAULT_ADDR/VAULT_TOKEN not set — release records will be exported unsigned",
    );
  }
  const attestation = createAttestationDomain({
    store: createReleaseAttestationPostgresStore(options.db),
    ...(options.signingConfig ? { signer: createVaultSigner(options.signingConfig) } : {}),
  });
  app.route("/api/releases", attestation.routes);
  return attestation;
}
