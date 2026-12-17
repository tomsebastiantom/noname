import "./load-env";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/**
 * The database migration entry point: journaled Drizzle migrations followed by the non-transactional
 * concurrent-index statements in `drizzle/concurrent/`.
 *
 * Drizzle wraps each migration in a transaction, so `CREATE INDEX CONCURRENTLY` cannot live there.
 * `documents` is a hot table and a plain CREATE INDEX would block writes for the whole build. The
 * concurrent files are applied one statement per autocommit query on the same connection after the
 * journaled migrations commit; `IF NOT EXISTS` makes a retry safe. `db:migrate` and the deploy
 * migrate Job call this file, not `drizzle-kit migrate` directly.
 *
 * Usage: `pnpm --filter @noname/server db:migrate` (requires DATABASE_URL).
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));
const CONCURRENT_FOLDER = join(MIGRATIONS_FOLDER, "concurrent");
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

const splitConcurrentStatements = (sqlText: string): string[] =>
  sqlText
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => {
      const withoutComments = statement
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim();
      return withoutComments.length > 0;
    });

type PostgresClient = ReturnType<typeof postgres>;

async function applyConcurrentIndexes(client: PostgresClient): Promise<void> {
  let files: string[];
  try {
    files = readdirSync(CONCURRENT_FOLDER)
      .filter((name) => name.endsWith(".sql"))
      .sort();
  } catch {
    // No concurrent directory means there are no out-of-transaction indexes to apply.
    return;
  }
  for (const file of files) {
    const statements = splitConcurrentStatements(readFileSync(join(CONCURRENT_FOLDER, file), "utf8"));
    for (const statement of statements) {
      // Each call is its own autocommit statement; no transaction wrapper is opened here.
      await client.unsafe(statement);
    }
    console.log(`[migrate] applied ${statements.length} concurrent index statement(s) from ${file}`);
  }
}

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
    await applyConcurrentIndexes(client);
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
