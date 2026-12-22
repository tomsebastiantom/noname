/**
 * L81: the legacy approval table is dropped only after migration 0020 copied its rows.
 *
 * Skipped unless `NONAME_MIGRATION_TEST_DATABASE_URL` names a Postgres admin URL whose role may
 * CREATE DATABASE (an embedded Postgres server is fine). Each test creates a throwaway database,
 * applies the real journal through the real drizzle migrator, and drops it again, so the proof
 * never touches the configured development database.
 *
 * Run with the embedded-Postgres harness used by the lane:
 *   node .dsh/scratch/pgtest/run-l81.mjs
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";

const adminUrl = process.env.NONAME_MIGRATION_TEST_DATABASE_URL;
const MIGRATIONS = path.join(process.cwd(), "packages/server/drizzle");

type LegacyRow = {
  id: string;
  taskId: string;
  tool: string;
  decision: "approved" | "rejected";
  reason: string;
  actorId: string;
};

const ORG = "org-l81-legacy";
const ACTOR = "user-l81-legacy";
const TASK_ID = "11111111-1111-4111-8111-111111111111";
const LEGACY_ROWS: LegacyRow[] = [
  {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    taskId: TASK_ID,
    tool: "generateLayoutDraft",
    decision: "approved",
    reason: "old proposal ok",
    actorId: ACTOR,
  },
  {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    taskId: TASK_ID,
    tool: "nango_trigger",
    decision: "rejected",
    reason: "old external no",
    actorId: ACTOR,
  },
  {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    taskId: TASK_ID,
    tool: "patchLayoutDraft",
    decision: "approved",
    reason: "old live write ok",
    actorId: ACTOR,
  },
];

function databaseName(): string {
  return `noname_l81_${randomUUID().replaceAll("-", "")}`;
}

function quoteIdentifier(value: string): string {
  // The generated database name is lowercase alphanumeric plus underscores.
  if (!/^[a-z0-9_]+$/.test(value)) throw new Error(`unsafe database name: ${value}`);
  return `"${value}"`;
}

/** Copy the real journal up to (excluding) 0020 so legacy rows exist before the copy runs. */
function writeMigrationPrefix(target: string): void {
  const journal = JSON.parse(
    fs.readFileSync(path.join(MIGRATIONS, "meta", "_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string; when: number }> };
  const entries = journal.entries.filter((entry) => entry.tag < "0020_");
  if (!entries.some((entry) => entry.tag.startsWith("0019_"))) {
    throw new Error("0019_external_connections is missing from the journal");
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

async function insertLegacyRows(
  client: ReturnType<typeof postgres>,
  rows: readonly LegacyRow[],
): Promise<void> {
  for (const row of rows) {
    await client.unsafe(
      `INSERT INTO agent_approvals (id, org_id, task_id, tool, decision, reason, actor_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
      [row.id, ORG, row.taskId, row.tool, row.decision, row.reason, row.actorId],
    );
  }
}

describe.skipIf(!adminUrl)(
  "L81 approval migration: 0020 copies legacy rows, 0021 drops the legacy table",
  () => {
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

    it("fresh 0000→0019, legacy rows, then 0020→0021 keeps them in items after the drop", async () => {
      await withFreshDatabase(async (client) => {
        const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "noname-l81-prefix-"));
        try {
          writeMigrationPrefix(prefix);
          const db = drizzle(client);
          await migrate(db, { migrationsFolder: prefix });
          await insertLegacyRows(client, LEGACY_ROWS);
          const legacyCount = await client.unsafe(
            `SELECT count(*)::int AS count FROM agent_approvals WHERE org_id = $1`,
            [ORG],
          );
          expect(legacyCount[0]?.count).toBe(LEGACY_ROWS.length);

          // Apply the repository journal as deployed: 0000→0019 are already recorded, so 0020
          // copies the legacy rows into items and then 0021 drops the old table.
          await migrate(db, { migrationsFolder: MIGRATIONS });
        } finally {
          try {
            fs.rmSync(prefix, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
          } catch (error) {
            // Windows can hold a temp fixture handle past the retry budget; the database work is done.
            console.warn(
              `migration fixture temp dir was not removed (${String(error)}): ${prefix}`,
            );
          }
        }

        const legacyTable = await client.unsafe(
          `SELECT to_regclass('public.agent_approvals') AS table`,
        );
        expect(legacyTable[0]?.table).toBeNull();
        const legacyEnum = await client.unsafe(
          `SELECT typname FROM pg_type WHERE typname = 'agent_approval_decision'`,
        );
        expect(legacyEnum).toHaveLength(0);

        const requests = (await client.unsafe(
          `SELECT id, task_id AS "taskId", run_id AS "runId", status, created_by AS "createdBy"
             FROM agent_approval_requests WHERE org_id = $1 ORDER BY id`,
          [ORG],
        )) as Array<{
          id: string;
          taskId: string;
          runId: string;
          status: string;
          createdBy: string;
        }>;
        expect(requests).toHaveLength(LEGACY_ROWS.length);
        expect(requests.map((row) => row.id).sort()).toEqual(
          LEGACY_ROWS.map((row) => row.id).sort(),
        );
        for (const row of LEGACY_ROWS) {
          expect(requests.find((request) => request.id === row.id)).toMatchObject({
            taskId: row.taskId,
            runId: row.taskId,
            status: "resolved",
            createdBy: row.actorId,
          });
        }

        const items = (await client.unsafe(
          `SELECT request_id AS "requestId", tool, tool_call_id AS "toolCallId",
                    args_hash AS "argsHash", effect, decision, decided_by AS "decidedBy", reason
             FROM agent_approval_items WHERE org_id = $1 ORDER BY tool`,
          [ORG],
        )) as Array<{
          requestId: string;
          tool: string;
          toolCallId: string;
          argsHash: string;
          effect: string;
          decision: string;
          decidedBy: string;
          reason: string;
        }>;
        expect(items).toHaveLength(LEGACY_ROWS.length);
        const effectByTool: Record<string, string> = {
          generateLayoutDraft: "legacy",
          nango_trigger: "external_effect",
          patchLayoutDraft: "live_write",
        };
        for (const row of LEGACY_ROWS) {
          const item = items.find((entry) => entry.tool === row.tool);
          expect(item).toMatchObject({
            requestId: row.id,
            toolCallId: `legacy:${row.id}`,
            argsHash: "legacy:unbound",
            effect: effectByTool[row.tool],
            decision: row.decision,
            decidedBy: row.actorId,
            reason: row.reason,
          });
        }

        // The surviving history is readable through the runtime storage after the drop.
        const storage = createPostgresAgentTaskStorage(drizzle(client));
        const stored = await storage.listApprovalRequests(ORG, TASK_ID);
        expect(stored).toHaveLength(LEGACY_ROWS.length);
        expect(
          stored.flatMap((request) => request.items.map((entry) => entry.toolCallId)).sort(),
        ).toEqual(LEGACY_ROWS.map((row) => `legacy:${row.id}`).sort());
      });
    }, 120_000);

    it("migrating a brand-new database 0000→0021 applies cleanly without the legacy table", async () => {
      await withFreshDatabase(async (client) => {
        await migrate(drizzle(client), { migrationsFolder: MIGRATIONS });
        const legacyTable = await client.unsafe(
          `SELECT to_regclass('public.agent_approvals') AS table`,
        );
        expect(legacyTable[0]?.table).toBeNull();
        const legacyEnum = await client.unsafe(
          `SELECT typname FROM pg_type WHERE typname = 'agent_approval_decision'`,
        );
        expect(legacyEnum).toHaveLength(0);
        const requests = await client.unsafe(
          `SELECT count(*)::int AS count FROM agent_approval_requests`,
        );
        expect(requests[0]?.count).toBe(0);
        const tables = await client.unsafe(
          `SELECT to_regclass('public.agent_approval_items')::text AS items,
                    to_regclass('public.agent_approval_requests')::text AS requests,
                    to_regclass('public.agent_review_requests')::text AS reviews`,
        );
        expect(tables[0]).toMatchObject({
          items: "agent_approval_items",
          requests: "agent_approval_requests",
          reviews: "agent_review_requests",
        });
      });
    }, 120_000);
  },
);
