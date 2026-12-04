/**
 * Replace auth-provider secrets in historical op payloads (SRV-ID-04, step 5 of §E).
 *
 * Dry-run by default. `--apply` takes a snapshot of every affected row to a timestamped file **before** it writes, prints the path, and refuses to continue if the snapshot cannot be
 * written: the rollback for this change is that file, so it must exist first.
 */
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
  AUTH_PROVIDER_CONTENT_TYPE,
  redactAuthProviderOpPayload,
} from "../src/domains/documents/content-types/auth-provider/content";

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

const sql = postgres(databaseUrl, { max: 1 });
try {
  const rows = await sql`
    select o.id, o.payload
    from document_ops o
    join documents d on d.id = o.document_id
    where d.type = ${AUTH_PROVIDER_CONTENT_TYPE}
    order by o.id
  `;

  const affected = rows
    .map((row) => ({ id: row.id as string, ...redactAuthProviderOpPayload(row.payload) }))
    .filter((entry) => entry.changed);

  console.log(`${apply ? "apply" : "dry-run"}: ${affected.length} of ${rows.length} op rows contain a secret`);

  if (apply && affected.length > 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const snapshot = resolve(repoRoot, `docs/2026-11-28/scraps/scrub-backup-${stamp}.json`);
    fs.mkdirSync(dirname(snapshot), { recursive: true });
    fs.writeFileSync(
      snapshot,
      JSON.stringify(
        affected.map((entry) => ({
          id: entry.id,
          payload: rows.find((row) => row.id === entry.id)?.payload,
        })),
        null,
        2,
      ),
    );
    console.log(`snapshot: ${snapshot}`);

    for (const entry of affected) {
      await sql`update document_ops set payload = ${JSON.stringify(entry.value)}::jsonb where id = ${entry.id}`;
    }
    const after = await sql`
      select count(*)::int as count
      from document_ops o
      join documents d on d.id = o.document_id
      where d.type = ${AUTH_PROVIDER_CONTENT_TYPE}
        and o.payload::text ~ '(client_secret|clientSecret|private_key|privateKey)'
    `;
    console.log(`updated ${affected.length} rows; rows still matching a secret key afterwards: ${after[0]?.count ?? 0}`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
