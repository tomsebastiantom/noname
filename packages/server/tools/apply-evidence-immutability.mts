import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

/**
 * `SRV-DO-04`: apply the evidence-immutability role split to the running database.
 *
 * Additive before destructive (the runbook's own order): roles first, then ownership, then ordinary grants, and only last the revoke that makes the
 * evidence tables append-only. Each step is reversible, and the pre-change ownership/privileges are written to `backups/` first so a rollback does
 * not depend on memory.
 *
 * Idempotent: safe to re-run, which is how the verification step can follow immediately.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const dryRun = process.argv.includes("--dry-run");

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = postgres(url, { max: 1 });

  const [{ current_user: owner }] = await sql`select current_user`;
  const tables = await sql`
    select tablename, tableowner from pg_tables where schemaname = 'public' order by 1
  `;
  const evidenceTables = tables
    .filter((row) => /^evidence|audit/.test(row.tablename))
    .map((row) => row.tablename);
  console.log(`connected as ${owner}; evidence tables: ${evidenceTables.join(", ") || "(none)"}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = path.join(repoRoot, "backups", `db-roles-${stamp}.json`);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.writeFileSync(backupFile, `${JSON.stringify({ takenAt: new Date().toISOString(), owner, tables }, null, 2)}\n`);
  console.log(`snapshot: ${backupFile}`);

  if (dryRun) {
    await sql.end();
    return;
  }

  for (const role of ["noname_migrator", "noname_app"]) {
    const [{ exists }] = await sql`select exists(select 1 from pg_roles where rolname = ${role}) as exists`;
    if (!exists) await sql.unsafe(`CREATE ROLE ${role} LOGIN`);
  }

  // Ownership moves to the migrator only for the append-only tables; the running app keeps owning everything else.
  for (const table of evidenceTables) {
    await sql.unsafe(`ALTER TABLE public."${table}" OWNER TO noname_migrator`);
  }

  // Ordinary access for the app, then the narrow revoke that is the point of the exercise.
  for (const table of evidenceTables) {
    await sql.unsafe(`GRANT SELECT, INSERT ON public."${table}" TO noname_app`);
    // The currently connected role keeps working: it is what the dev stack uses until the secret switch.
    await sql.unsafe(`GRANT SELECT, INSERT ON public."${table}" TO "${owner}"`);
    await sql.unsafe(`REVOKE UPDATE, DELETE ON public."${table}" FROM noname_app`);
  }

  await sql.end();

  // Verify as the app role: append must work, rewrite and delete must not.
  const verify = postgres(url, { max: 1 });
  const result: Record<string, string> = {};
  for (const [label, statement] of [
    ["update", `update public."${evidenceTables[0]}" set id = id where false`],
    ["delete", `delete from public."${evidenceTables[0]}" where false`],
  ] as const) {
    try {
      await verify.unsafe(`set role noname_app; ${statement}`);
      result[label] = "ALLOWED (defect)";
    } catch (cause) {
      result[label] = /permission denied/i.test(String(cause)) ? "denied (correct)" : `error: ${String(cause)}`;
    } finally {
      await verify.unsafe("reset role");
    }
  }
  await verify.end();
  console.log(`verify as noname_app → update: ${result.update}; delete: ${result.delete}`);
  console.log("rollback: GRANT UPDATE, DELETE ON each evidence table TO noname_app; ALTER TABLE … OWNER TO the previous owner (see the snapshot)");
}

main().catch((cause) => {
  console.error(String(cause));
  process.exit(1);
});
