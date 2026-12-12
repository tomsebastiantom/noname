#!/usr/bin/env tsx
/**
 * ClickHouse schema migration — the deploy step the API must not do itself.
 *
 * ClickHouse has no transactional DDL, so a half-applied migration leaves a partial schema and two
 * replicas racing the same `ALTER` is how a schema failure becomes a crash-looping pod. The schema is
 * therefore migrated by a caller that runs **before** the API rolls (the `clickhouse-migrate` Job in
 * `deploy/base/jobs/`, or `pnpm clickhouse:migrate` locally), never at boot.
 *
 * It lives next to the SQL it applies, inside `packages/server`, because `@clickhouse/client` is that
 * package's dependency: from the repository root the import cannot resolve, which is how the old
 * documented command came to be broken.
 *
 * What "applied" means: `schema_migrations(version)` holds one row per SQL file that has been run, so a
 * re-run is a no-op and an operator can ask the schema version without reading the DDL.
 *
 * Usage:
 *   pnpm clickhouse:migrate            # apply every pending migration, then report
 *   pnpm clickhouse:migrate --status   # report only; exit 1 when the schema is behind (the pipeline's gate)
 *
 * Exit codes: 0 = schema is at head (applied, or nothing to apply), 1 = behind (`--status` only),
 * 2 = could not run (no connection, bad migration).
 */
import "dotenv/config";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@clickhouse/client";

/** Resolved from this file, not the caller's cwd: the Job runs it from /app, a developer from anywhere. */
export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

export interface ClickHouseMigration {
  /** The file name without `.sql` — the value recorded in `schema_migrations`. */
  version: string;
  sql: string;
}

export function clickHouseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLICKHOUSE_URL?.trim() || "http://localhost:8123";
}

/**
 * The database the API reads analytics from. It must be stated here, not left to the driver default: the
 * migration journal has to live in the SAME database as the tables, or the API reports "behind" forever
 * while the migrations sit in `default`.
 */
export function clickHouseDatabase(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLICKHOUSE_DB?.trim() || "app";
}

/**
 * Opens the client the CLI and the boot-time status probe both use.
 *
 * The timeout is finite on purpose: a migration command that hangs on an unreachable server is
 * indistinguishable from a slow one, and every deploy would wait for it.
 */
export function openClickHouseClient(env: NodeJS.ProcessEnv = process.env) {
  return createClient({
    url: clickHouseUrl(env),
    username: env.CLICKHOUSE_USER?.trim() || "noname",
    password: env.CLICKHOUSE_PASSWORD?.trim() || "noname_dev",
    database: clickHouseDatabase(env),
    request_timeout: Number(env.CLICKHOUSE_TIMEOUT_MS ?? 10_000),
  });
}

/** Drop `-- …` line comments, leaving the statements. Prose is not SQL, and a comment may contain a semicolon. */
export function stripSqlComments(sql: string): string {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

/**
 * The migration files in apply order.
 *
 * Lexical order is the contract: `0001_`, `0002_`, … zero-padded so a tenth migration cannot sort before
 * the second. A migration is applied whole-file; the statements inside it are split because ClickHouse's
 * HTTP interface runs one command per request.
 */
export function readMigrations(dir: string = MIGRATIONS_DIR): ClickHouseMigration[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({
      version: name.replace(/\.sql$/, ""),
      sql: readFileSync(join(dir, name), "utf8"),
    }));
}

/** The versions already recorded in `schema_migrations` (empty on a fresh database). */
export async function readAppliedVersions(
  client: ReturnType<typeof openClickHouseClient>,
): Promise<Set<string>> {
  await client.command({
    query:
      "CREATE TABLE IF NOT EXISTS schema_migrations (version String, applied_at DateTime DEFAULT now()) ENGINE = MergeTree() ORDER BY version",
  });
  const existing = await client.query({
    query: "SELECT version FROM schema_migrations",
    format: "JSONEachRow",
  });
  const rows = (await existing.json()) as { version: string }[];
  return new Set(rows.map((row) => row.version));
}

/** Pending migrations, oldest first — the whole plan, computed before anything is written. */
export function pendingMigrations(
  applied: ReadonlySet<string>,
  migrations: readonly ClickHouseMigration[] = readMigrations(),
): ClickHouseMigration[] {
  return migrations.filter((migration) => !applied.has(migration.version));
}

/**
 * Apply one migration and record it.
 *
 * The record is written **after** the statements, so a crash mid-file leaves the version unrecorded and
 * the next run re-applies it: every migration file must therefore be idempotent (`IF NOT EXISTS`, a no-op
 * `ALTER`). That is a rule for the SQL files, stated here because nothing can enforce it.
 */
export async function applyMigration(
  client: ReturnType<typeof openClickHouseClient>,
  migration: ClickHouseMigration,
): Promise<void> {
  for (const statement of stripSqlComments(migration.sql)
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)) {
    await client.command({ query: statement });
  }
  await client.insert({
    table: "schema_migrations",
    values: [{ version: migration.version }],
    format: "JSONEachRow",
  });
}

/**
 * Create the target database if it is missing.
 *
 * A fresh ClickHouse has no `app` database and a client pointed at it fails every query with
 * `UNKNOWN_DATABASE`, which reads like a schema problem. One connection to the default database avoids
 * that: the command is idempotent and runs before anything else.
 */
export async function ensureClickHouseDatabase(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const bootstrap = createClient({
    url: clickHouseUrl(env),
    username: env.CLICKHOUSE_USER?.trim() || "noname",
    password: env.CLICKHOUSE_PASSWORD?.trim() || "noname_dev",
    request_timeout: Number(env.CLICKHOUSE_TIMEOUT_MS ?? 10_000),
  });
  try {
    await bootstrap.command({
      query: `CREATE DATABASE IF NOT EXISTS \`${clickHouseDatabase(env)}\``,
    });
  } finally {
    await bootstrap.close();
  }
}

async function main(): Promise<number> {
  const statusOnly = process.argv.includes("--status");
  await ensureClickHouseDatabase();
  const client = openClickHouseClient();
  try {
    const applied = await readAppliedVersions(client);
    const migrations = readMigrations();
    const pending = pendingMigrations(applied, migrations);

    for (const migration of pending) {
      if (statusOnly) break;
      await applyMigration(client, migration);
      console.log(`clickhouse: applied ${migration.version}`);
    }

    const head = migrations.at(-1)?.version ?? "(none)";
    const behind = pending.map((migration) => migration.version);
    if (statusOnly) {
      console.log(
        `clickhouse: head=${head} applied=${applied.size}/${migrations.length} pending=${behind.join(", ") || "(none)"}`,
      );
      return behind.length === 0 ? 0 : 1;
    }
    console.log(
      behind.length === 0
        ? `clickhouse: nothing to apply (head=${head})`
        : `clickhouse: applied ${behind.length} migration(s), head=${head}`,
    );
    return 0;
  } finally {
    await client.close();
  }
}

// Only when executed (not when imported by a test or the boot probe).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then((code) => process.exit(code))
    .catch((cause: unknown) => {
      console.error(
        `clickhouse: cannot run (${clickHouseUrl()}): ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      process.exit(2);
    });
}
