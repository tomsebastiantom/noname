import { type AuthProviderSecretWriter, extractAuthProviderSecrets } from "./content";

/** One auth-provider document as the migration reads it. */
export interface AuthProviderSecretRow {
  id: string;
  orgId: string;
  data: Record<string, unknown>;
}

export interface AuthProviderSecretMigrationResult {
  /** Rows whose credentials moved, with the data to persist. */
  migrated: Array<{ id: string; orgId: string; data: Record<string, unknown> }>;
  /** Rows that already hold only a `secretRef` — the idempotence case. */
  skipped: string[];
}

/**
 * Plan the auth-provider secret migration (SRV-ID-04, step 4 of §E).
 *
 * Pure with respect to the database: it is handed rows and a writable store, performs the `putOrgSecret` calls, and returns the data to persist. Two consequences that matter:
 * running it twice produces `migrated: []` the second time (each row now holds a `secretRef` and no secret), and the same function serves the CLI and the test, so the test
 * cannot pass while the script does something else.
 */
export async function planAuthProviderSecretMigration(
  rows: readonly AuthProviderSecretRow[],
  store: AuthProviderSecretWriter,
  updatedBy: string,
): Promise<AuthProviderSecretMigrationResult> {
  const migrated: AuthProviderSecretMigrationResult["migrated"] = [];
  const skipped: string[] = [];

  for (const row of rows) {
    const result = await extractAuthProviderSecrets(row.orgId, row.data, store, updatedBy);
    if (result.moved) {
      migrated.push({ id: row.id, orgId: row.orgId, data: result.data });
    } else {
      skipped.push(row.id);
    }
  }

  return { migrated, skipped };
}
