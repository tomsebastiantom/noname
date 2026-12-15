import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * ClickHouse migration files, shared by the deploy CLI (`packages/server/clickhouse/migrate.ts`) and the API's
 * readiness probe.
 *
 * Kept under `src/` so `tsc -p tsconfig.build.json` (rootDir `src`) can compile the adapter that reports the schema
 * head. The path still resolves to `packages/server/clickhouse/migrations` from both `src/` and `dist/` because both
 * sit directly under `packages/server`.
 */
export const MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../clickhouse/migrations",
);

export interface ClickHouseMigration {
  /** The file name without `.sql` — the value recorded in `schema_migrations`. */
  version: string;
  sql: string;
}

/**
 * The migration files in apply order.
 *
 * Lexical order is the contract: `0001_`, `0002_`, … zero-padded so a tenth migration cannot sort before the second.
 * A migration is applied whole-file; the statements inside it are split because ClickHouse's HTTP interface runs one
 * command per request.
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
