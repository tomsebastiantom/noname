import "dotenv/config";
import postgres from "postgres";

/**
 * Apply `0039_documents_schema_version.sql` to the dev database.
 *
 * Additive with a default, so this is the safe-expand case the migration classifier accepts; the rollback is a single `DROP COLUMN` and is stated in
 * the migration file. Verified by reading the column back with its default and by counting rows that got the value.
 */
async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = postgres(url, { max: 1 });

  const [{ exists }] = await sql`
    select exists (
      select 1 from information_schema.columns
      where table_name = 'documents' and column_name = 'schema_version'
    ) as exists
  `;
  if (!exists) {
    await sql.unsafe(
      'ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "schema_version" integer NOT NULL DEFAULT 1',
    );
    console.log("applied: added documents.schema_version");
  } else {
    console.log("already present: documents.schema_version");
  }

  const [{ count }] = await sql`select count(*)::text as count from documents where schema_version = 1`;
  const [{ total }] = await sql`select count(*)::text as total from documents`;
  console.log(`rows at schema_version 1: ${count} of ${total}`);
  await sql.end();
}

main().catch((cause) => {
  console.error(String(cause));
  process.exit(1);
});
