/**
 * Move every auth-provider document's OAuth client secret into the secret store (SRV-ID-04, step 4 of §E).
 *
 * Dry-run by default: it prints what it would move and changes nothing. `--apply` writes — and it refuses to start unless Vault is configured, because the env fallback store
 * throws on `putOrgSecret` and a half-run migration is worse than none. Back up first; the rollback for the data rewrite is that backup, not a down-migration.
 */
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { createSecretStore } from "../src/composition/secrets";
import { planAuthProviderSecretMigration } from "../src/domains/documents/content-types/auth-provider/migration";
import { AUTH_PROVIDER_CONTENT_TYPE } from "../src/domains/documents/content-types/auth-provider/content";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const envFile = resolve(repoRoot, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && !line.trimStart().startsWith("#")) {
      const key = line.slice(0, at).trim();
      if (!process.env[key]) process.env[key] = line.slice(at + 1).trim();
    }
  }
}

const apply = process.argv.includes("--apply");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const { store, writable } = createSecretStore();
if (apply && !writable) {
  console.error("Refusing to apply: no writable secret store (VAULT_ADDR/VAULT_TOKEN unset).");
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1 });
try {
  const rows = await sql`
    select id, org_id as "orgId", data
    from documents
    where type = ${AUTH_PROVIDER_CONTENT_TYPE}
    order by id
  `;
  const plan = await planAuthProviderSecretMigration(
    rows as unknown as Parameters<typeof planAuthProviderSecretMigration>[0],
    store,
    "migration:SRV-ID-04",
  );

  console.log(
    `${apply ? "apply" : "dry-run"}: ${plan.migrated.length} to migrate, ${plan.skipped.length} already clean, ${rows.length} rows`,
  );

  if (apply) {
    for (const entry of plan.migrated) {
      await sql`
        update documents
        set data = ${JSON.stringify(entry.data)}::jsonb, updated_at = now()
        where id = ${entry.id} and org_id = ${entry.orgId}
      `;
    }
    console.log(`updated ${plan.migrated.length} rows`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
