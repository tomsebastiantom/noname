import "./load-env";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { StorageError } from "./kernel/errors/domain-error";

/**
 * The database migration entry point: journaled Drizzle migrations followed by the non-transactional
 * concurrent-index statements in `drizzle/concurrent/`.
 *
 * Drizzle wraps each migration in a transaction, so `CREATE INDEX CONCURRENTLY` cannot live there.
 * `documents` is a hot table and a plain CREATE INDEX would block writes for the whole build. The
 * concurrent files are applied one statement per autocommit query on the same connection after the
 * journaled migrations commit. `IF NOT EXISTS` alone is not enough for retry safety: an interrupted
 * build leaves an INVALID index with that name, which `IF NOT EXISTS` would skip forever. Each
 * statement therefore inspects `pg_index.indisvalid`, drops/rebuilds an invalid index, and verifies
 * the index is present and valid after the build; only then is the statement counted as completed.
 *
 * `db:migrate` and the deploy migrate Job call this file, not `drizzle-kit migrate` directly.
 *
 * Usage: `pnpm --filter @noname/server db:migrate` (requires DATABASE_URL).
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));
const CONCURRENT_FOLDER = join(MIGRATIONS_FOLDER, "concurrent");
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

export interface ConcurrentIndexMigrationClient {
  unsafe(query: string, parameters?: unknown[]): Promise<unknown>;
}

const INDEX_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CONCURRENT_INDEX_STATEMENT =
  /^CREATE (?:UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s+ON\s+"?[A-Za-z_][A-Za-z0-9_]*"?/i;

const codeOnly = (statement: string): string =>
  statement
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .trim();

export const splitConcurrentStatements = (sqlText: string): string[] =>
  sqlText
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => codeOnly(statement).length > 0);

/** Parse the trusted migration statement into the index name this runner must verify. */
export function parseConcurrentIndexStatement(statement: string): { name: string } {
  const match = CONCURRENT_INDEX_STATEMENT.exec(codeOnly(statement));
  const name = match?.[1];
  if (!name || !INDEX_NAME.test(name)) {
    throw new StorageError(
      `[migrate] unsupported concurrent-index statement: ${codeOnly(statement).slice(0, 160)}`,
    );
  }
  return { name };
}

const INSPECT_INDEX_SQL = `
  SELECT i.indisvalid AS valid
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = $1
  LIMIT 1
`;

type IndexState = { valid: boolean };

/** Read the real index state from the catalog; absence returns null, invalid is `{ valid:false }`. */
export async function inspectConcurrentIndex(
  client: ConcurrentIndexMigrationClient,
  name: string,
): Promise<IndexState | null> {
  if (!INDEX_NAME.test(name)) {
    throw new StorageError(`[migrate] unsafe index identifier '${name}'`);
  }
  const rows = (await client.unsafe(INSPECT_INDEX_SQL, [name])) as Array<{ valid?: unknown }>;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return { valid: rows[0]?.valid === true };
}

export type ConcurrentIndexOutcome = "created" | "already_valid";

/**
 * Bring one concurrent index to a verified-valid state.
 *
 * - existing and `indisvalid=true`: complete (skip DDL);
 * - existing and `indisvalid=false`: DROP INDEX CONCURRENTLY, then rebuild;
 * - absent: build;
 * - after the build, re-read `pg_index.indisvalid`; anything other than present+valid is a failure.
 */
export async function ensureConcurrentIndex(
  client: ConcurrentIndexMigrationClient,
  statement: string,
  log: (message: string) => void = console.log,
): Promise<ConcurrentIndexOutcome> {
  const { name } = parseConcurrentIndexStatement(statement);
  const before = await inspectConcurrentIndex(client, name);
  if (before?.valid) return "already_valid";
  if (before && !before.valid) {
    log(`[migrate] dropping invalid index ${name} before rebuilding it concurrently`);
    await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`);
  }
  await client.unsafe(statement);
  const after = await inspectConcurrentIndex(client, name);
  if (!after?.valid) {
    throw new StorageError(
      `[migrate] concurrent index ${name} is not valid after its build (indisvalid=${after ? String(after.valid) : "missing"}); retry after investigating pg_index`,
    );
  }
  return "created";
}

/**
 * The directory is part of this migration. A missing directory is a deployment/packaging error,
 * never an empty migration set: only a genuinely absent optional path with no committed files
 * could be tolerated, and this repository commits `drizzle/concurrent/`.
 */
export function listConcurrentSqlFiles(folder: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new StorageError(
        `[migrate] expected the concurrent-index directory at ${folder}, but it is missing; refusing to report the migration complete`,
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    throw error;
  }
  return entries.filter((name) => name.endsWith(".sql")).sort();
}

export async function applyConcurrentIndexes(
  client: ConcurrentIndexMigrationClient,
  folder: string = CONCURRENT_FOLDER,
  log: (message: string) => void = console.log,
): Promise<{ completed: number; rebuilt: number }> {
  const files = listConcurrentSqlFiles(folder);
  let completed = 0;
  let rebuilt = 0;
  for (const file of files) {
    const statements = splitConcurrentStatements(readFileSync(join(folder, file), "utf8"));
    for (const statement of statements) {
      const { name } = parseConcurrentIndexStatement(statement);
      const before = await inspectConcurrentIndex(client, name);
      if (before && !before.valid) rebuilt += 1;
      const outcome = await ensureConcurrentIndex(client, statement, log);
      completed += 1;
      log(
        `[migrate] ${outcome === "already_valid" ? "verified" : "built"} concurrent index ${name}`,
      );
    }
    log(`[migrate] completed ${statements.length} concurrent index statement(s) from ${file}`);
  }
  return { completed, rebuilt };
}

type PostgresClient = ReturnType<typeof postgres>;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("[migrate] DATABASE_URL is required");
    process.exitCode = 1;
    return;
  }
  const client = postgres(databaseUrl, { max: 1 });
  try {
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    await applyConcurrentIndexes(client as unknown as ConcurrentIndexMigrationClient);
  } finally {
    await client.end();
  }
}

const directEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (directEntry) {
  main().catch((error) => {
    console.error("[migrate] failed", error);
    process.exitCode = 1;
  });
}
