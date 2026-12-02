#!/usr/bin/env tsx
/**
 * ClickHouse schema migration (SRV-DO-08).
 *
 * ClickHouse has no transactional DDL, so the schema cannot be migrated safely from a booting API: two replicas racing the same ALTER is how a schema failure becomes
 * a crash-looping pod. This script is the migration step a deploy runs **before** the API starts. It records what it applied in `schema_migrations`, so a re-run is a
 * no-op and an operator can see the version.
 *
 * Usage: `pnpm clickhouse:migrate` (requires CLICKHOUSE_URL and, in production, credentials).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@clickhouse/client";

const migrationsDir = join(process.cwd(), "packages/server/clickhouse/migrations");
const client = createClient({
  url: process.env.CLICKHOUSE_URL ?? "http://localhost:8123",
  username: process.env.CLICKHOUSE_USER ?? "noname",
  password: process.env.CLICKHOUSE_PASSWORD ?? "noname_dev",
});

await client.command({
  query:
    "CREATE TABLE IF NOT EXISTS schema_migrations (version String, applied_at DateTime DEFAULT now()) ENGINE = MergeTree() ORDER BY version",
});

const applied = new Set<string>();
const existing = await client.query({
  query: "SELECT version FROM schema_migrations",
  format: "JSONEachRow",
});
for (const row of (await existing.json()) as { version: string }[]) applied.add(row.version);

const pending = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .filter((name) => !applied.has(name.replace(/\.sql$/, "")));

if (pending.length === 0) {
  console.log("clickhouse: nothing to apply");
} else {
  for (const name of pending) {
    const version = name.replace(/\.sql$/, "");
    const sql = readFileSync(join(migrationsDir, name), "utf8");
    // Statements are separated by semicolons; ClickHouse's HTTP interface runs one command per request.
    for (const statement of sql
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith("--"))) {
      await client.command({ query: statement });
    }
    await client.insert({
      table: "schema_migrations",
      values: [{ version }],
      format: "JSONEachRow",
    });
    console.log(`clickhouse: applied ${version}`);
  }
}

await client.close();
