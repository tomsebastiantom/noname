/**
 * L83/D16: migration 0022 adds `releases.contract_release` as an additive, non-destructive step.
 *
 * Existing releases must read as non-contract (false), and the Postgres adapter must round-trip an
 * explicitly marked contract release. Skipped unless `NONAME_MIGRATION_TEST_DATABASE_URL` names a
 * Postgres admin URL whose role may CREATE DATABASE (an embedded Postgres server is fine). Each
 * test creates and drops its own throwaway database, so the configured development database is
 * never touched.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresReleaseStore } from "./adapters/postgres";
import type { CreateReleaseInput } from "./ports";

const adminUrl = process.env.NONAME_MIGRATION_TEST_DATABASE_URL;
const MIGRATIONS = path.join(process.cwd(), "packages/server/drizzle");
const ORG = "org-l83-contract-release";

function databaseName(): string {
  return `noname_l83_${randomUUID().replaceAll("-", "")}`;
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z0-9_]+$/.test(value)) throw new Error(`unsafe database name: ${value}`);
  return `"${value}"`;
}

/** Copy the real journal up to (excluding) 0022, so the pre-migration row predates the column. */
function writeMigrationPrefix(target: string): void {
  const journal = JSON.parse(
    fs.readFileSync(path.join(MIGRATIONS, "meta", "_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string; when: number }> };
  const entries = journal.entries.filter((entry) => entry.tag < "0022_");
  if (!entries.some((entry) => entry.tag.startsWith("0021_"))) {
    throw new Error("0021_drop_legacy_agent_approvals is missing from the journal");
  }
  fs.mkdirSync(path.join(target, "meta"), { recursive: true });
  for (const entry of entries) {
    fs.copyFileSync(
      path.join(MIGRATIONS, `${entry.tag}.sql`),
      path.join(target, `${entry.tag}.sql`),
    );
  }
  fs.writeFileSync(
    path.join(target, "meta", "_journal.json"),
    JSON.stringify({ ...journal, entries }),
  );
}

describe.skipIf(!adminUrl)("L83 release contract column: 0022 is additive after 0021", () => {
  let admin: ReturnType<typeof postgres>;
  const createdDatabases: string[] = [];

  beforeAll(() => {
    admin = postgres(adminUrl as string, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    for (const name of createdDatabases) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
    }
    await admin.end({ timeout: 5 });
  });

  async function withFreshDatabase(
    run: (client: ReturnType<typeof postgres>) => Promise<void>,
  ): Promise<void> {
    const name = databaseName();
    createdDatabases.push(name);
    await admin.unsafe(`CREATE DATABASE ${quoteIdentifier(name)}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${name}`;
    const client = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      await run(client);
    } finally {
      await client.end({ timeout: 5 });
    }
  }

  it("adds contract_release defaulting false and round-trips an explicit contract release", async () => {
    await withFreshDatabase(async (client) => {
      const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "noname-l83-prefix-"));
      try {
        writeMigrationPrefix(prefix);
        const db = drizzle(client);
        await migrate(db, { migrationsFolder: prefix });

        await client.unsafe(
          `INSERT INTO releases (id, org_id, platform_version, checks_version, state, created_by)
             VALUES ($1, $2, 'v1', 'c1', 'ready', 'tester')`,
          ["11111111-1111-4111-8111-111111111111", ORG],
        );

        // Apply the repository journal as deployed: 0000→0021 are already recorded, so only 0022 runs.
        await migrate(db, { migrationsFolder: MIGRATIONS });
      } finally {
        try {
          fs.rmSync(prefix, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
        } catch (error) {
          // Windows can hold a temp fixture handle past the retry budget; the database work is done.
          console.warn(`migration fixture temp dir was not removed (${String(error)}): ${prefix}`);
        }
      }

      const column = await client.unsafe(
        `SELECT data_type, is_nullable, column_default
             FROM information_schema.columns
            WHERE table_name = 'releases' AND column_name = 'contract_release'`,
      );
      expect(column[0]).toMatchObject({
        data_type: "boolean",
        is_nullable: "NO",
      });
      expect(String(column[0]?.column_default)).toContain("false");

      const existing = await client.unsafe(
        `SELECT contract_release AS "contractRelease" FROM releases WHERE id = $1`,
        ["11111111-1111-4111-8111-111111111111"],
      );
      expect(existing[0]?.contractRelease).toBe(false);

      const store = createPostgresReleaseStore(drizzle(client));
      const contractRelease: CreateReleaseInput = {
        platformVersion: "v2",
        checksVersion: "c2",
        contractRelease: true,
        artifacts: [
          { kind: "config", ref: "r2://bucket/contract.json", digest: "sha256:aaaaaaaa1111" },
        ],
      };
      const created = await store.create(ORG, contractRelease, "tester");
      expect(created.contractRelease).toBe(true);
      expect((await store.findById(ORG, created.id))?.contractRelease).toBe(true);
    });
  }, 120_000);
});
