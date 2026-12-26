import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyConcurrentIndexes,
  type ConcurrentIndexMigrationClient,
  ensureConcurrentIndex,
  inspectConcurrentIndex,
  listConcurrentSqlFiles,
  parseConcurrentIndexStatement,
  splitConcurrentStatements,
} from "./migrate";

const ROOT = process.cwd();
const DRIZZLE = path.join(ROOT, "packages/server/drizzle");

function statements(sqlText: string): string[] {
  return sqlText
    .split("--> statement-breakpoint")
    .map((statement) =>
      statement
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

describe("platform-admin registry index migration safety", () => {
  it("keeps index DDL out of the transactional 0017 migration", () => {
    const transactional = fs.readFileSync(
      path.join(DRIZZLE, "0017_platform_admin_registry_indexes.sql"),
      "utf8",
    );
    expect(statements(transactional)).toEqual([]);
  });

  it("declares every 0017 index as a non-transactional CONCURRENTLY statement", () => {
    const concurrentFile = path.join(
      DRIZZLE,
      "concurrent/0017_platform_admin_registry_indexes.sql",
    );
    const concurrent = statements(fs.readFileSync(concurrentFile, "utf8"));
    expect(concurrent).toHaveLength(8);
    for (const statement of concurrent) {
      expect(statement).toMatch(/^CREATE (?:UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS/i);
    }
    const all = concurrent.join("\n");
    for (const index of [
      "documents_platform_admin_panels_list_idx",
      "documents_platform_admin_panels_status_list_idx",
      "documents_platform_admin_routes_list_idx",
      "documents_platform_admin_routes_status_list_idx",
      "documents_platform_admin_panels_published_idx",
      "documents_platform_admin_routes_published_idx",
      "documents_admin_route_platform_path_unique",
      "documents_admin_route_tenant_path_unique",
    ]) {
      expect(all).toContain(index);
    }
  });

  it("keeps every concurrent index file CONCURRENTLY-only", () => {
    const dir = path.join(DRIZZLE, "concurrent");
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".sql"))) {
      for (const statement of statements(fs.readFileSync(path.join(dir, file), "utf8"))) {
        expect(statement, `${file}: ${statement.slice(0, 80)}`).toMatch(
          /^CREATE (?:UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS/i,
        );
      }
    }
  });

  it("runs both phases through the package migrate entrypoint and the deploy Job", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "packages/server/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(packageJson.scripts["db:migrate"]).toBe("tsx src/migrate.ts");

    const apiYaml = fs.readFileSync(path.join(ROOT, "deploy/base/app/api.yaml"), "utf8");
    expect(apiYaml).toContain('"src/migrate.ts"');
    expect(apiYaml).not.toMatch(/command:\s*\[[^\]]*drizzle-kit[^\]]*migrate/);
  });
});

function fakeIndexClient(options: {
  initial?: Record<string, boolean>;
  afterCreate?: (name: string) => boolean | undefined;
}) {
  const states = new Map<string, boolean>(Object.entries(options.initial ?? {}));
  const calls: Array<{ query: string; parameters?: unknown[] }> = [];
  const client: ConcurrentIndexMigrationClient = {
    async unsafe(query, parameters) {
      calls.push({ query, parameters });
      if (query.includes("FROM pg_index")) {
        const name = String(parameters?.[0] ?? "");
        const valid = states.get(name);
        return valid === undefined ? [] : [{ valid }];
      }
      if (query.includes("DROP INDEX CONCURRENTLY")) {
        const name = /"([^"]+)"/.exec(query)?.[1] ?? "";
        states.delete(name);
        return [];
      }
      if (query.includes("CREATE") && query.includes("INDEX")) {
        const { name } = parseConcurrentIndexStatement(query);
        const valid = options.afterCreate?.(name);
        if (valid !== undefined) states.set(name, valid);
        return [];
      }
      return [];
    },
  };
  return { client, calls, states };
}

const ONE_CONCURRENT_STATEMENT = (
  fs
    .readFileSync(path.join(DRIZZLE, "concurrent/0017_platform_admin_registry_indexes.sql"), "utf8")
    .split("--> statement-breakpoint")[0] ?? ""
).trim();

describe("concurrent index runner retry safety", () => {
  it("drops an existing INVALID index, rebuilds it, and verifies indisvalid", async () => {
    const name = parseConcurrentIndexStatement(ONE_CONCURRENT_STATEMENT).name;
    const { client, calls, states } = fakeIndexClient({
      initial: { [name]: false },
      afterCreate: () => true,
    });
    const outcome = await ensureConcurrentIndex(client, ONE_CONCURRENT_STATEMENT, () => undefined);
    expect(outcome).toBe("created");
    expect(calls.some((call) => call.query.includes("DROP INDEX CONCURRENTLY"))).toBe(true);
    expect(calls.some((call) => call.query.includes("CREATE INDEX CONCURRENTLY"))).toBe(true);
    expect(states.get(name)).toBe(true);
    expect(await inspectConcurrentIndex(client, name)).toEqual({ valid: true });
  });

  it("rejects a rebuild that is still INVALID or missing after the statement", async () => {
    for (const afterCreate of [() => false, () => undefined]) {
      const { client } = fakeIndexClient({ initial: {}, afterCreate });
      await expect(
        ensureConcurrentIndex(client, ONE_CONCURRENT_STATEMENT, () => undefined),
      ).rejects.toThrow(/not valid after its build/);
    }
  });

  it("treats an existing valid index as complete without rebuilding it", async () => {
    const name = parseConcurrentIndexStatement(ONE_CONCURRENT_STATEMENT).name;
    const { client, calls } = fakeIndexClient({ initial: { [name]: true } });
    const outcome = await ensureConcurrentIndex(client, ONE_CONCURRENT_STATEMENT, () => undefined);
    expect(outcome).toBe("already_valid");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toContain("FROM pg_index");
  });

  it("counts completed statements only after each index is verified valid", async () => {
    const files = listConcurrentSqlFiles(path.join(DRIZZLE, "concurrent"));
    expect(files).toEqual([
      "0017_platform_admin_registry_indexes.sql",
      "0023_comms_inbox_idempotency.sql",
      "0028_lifecycle_attempts_audit_order.sql",
      "0030_auth_lifecycle_attempt_retention.sql",
      "0031_documents_live_key_id_index.sql",
      "0032_content_scope_keyset_indexes.sql",
      "0033_notification_template_live_key_unique.sql",
      "0035_llm_provider_name_ci_unique.sql",
    ]);
    const statements = splitConcurrentStatements(
      fs.readFileSync(path.join(DRIZZLE, "concurrent", files[0]!), "utf8"),
    );
    const { client, states } = fakeIndexClient({});
    // Fake CREATE defaults to leaving the index missing; the runner must not report completion.
    await expect(
      applyConcurrentIndexes(client, path.join(DRIZZLE, "concurrent"), () => undefined),
    ).rejects.toThrow(/not valid after its build/);
    expect(states.size).toBe(0);
    expect(statements).toHaveLength(8);
  });

  it("builds the inbox idempotency index only in the concurrent file", () => {
    const journaled = fs
      .readFileSync(path.join(DRIZZLE, "0023_add_inbox_idempotency.sql"), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(journaled).not.toMatch(/CREATE (?:UNIQUE )?INDEX/i);

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent", "0023_comms_inbox_idempotency.sql"),
      "utf8",
    );
    expect(concurrent).toContain(
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "comms_inbox_org_idempotency_idx"',
    );
    expect(splitConcurrentStatements(concurrent)).toHaveLength(1);
  });

  it("keeps 0028 hot-table index DDL out of the journaled migration", () => {
    const journaled = fs.readFileSync(
      path.join(DRIZZLE, "0028_lifecycle_attempts_audit_order.sql"),
      "utf8",
    );
    expect(statements(journaled)).toHaveLength(1);
    expect(statements(journaled)[0]).toMatch(/^CREATE TABLE "auth_lifecycle_attempts"/);
    expect(statements(journaled)[0]).not.toMatch(/CREATE (?:UNIQUE )?INDEX/i);

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent", "0028_lifecycle_attempts_audit_order.sql"),
      "utf8",
    );
    const concurrentStatements = statements(concurrent);
    expect(concurrentStatements).toHaveLength(8);
    for (const statement of concurrentStatements) {
      expect(statement).toMatch(/^CREATE (?:UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS/i);
    }
    for (const index of [
      "auth_lifecycle_attempts_org_idempotency_idx",
      "auth_lifecycle_attempts_open_target_idx",
      "auth_lifecycle_attempts_org_target_idx",
      "evidence_audit_org_occurred_id_idx",
      "evidence_audit_org_subject_occurred_id_idx",
      "evidence_audit_occurred_id_idx",
      "evidence_audit_action_occurred_id_idx",
      "evidence_audit_actor_occurred_id_idx",
    ]) {
      expect(concurrent).toContain(index);
    }
  });

  it("keeps 0030 retention index DDL out of the journaled migration and CONCURRENTLY in its phase", () => {
    const journaled = fs.readFileSync(
      path.join(DRIZZLE, "0030_auth_lifecycle_attempt_retention.sql"),
      "utf8",
    );
    expect(statements(journaled)).toEqual([]);

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent", "0030_auth_lifecycle_attempt_retention.sql"),
      "utf8",
    );
    const concurrentStatements = statements(concurrent);
    expect(concurrentStatements).toHaveLength(1);
    expect(concurrentStatements[0]).toMatch(
      /^CREATE INDEX CONCURRENTLY IF NOT EXISTS "auth_lifecycle_attempts_status_updated_idx" ON "auth_lifecycle_attempts" USING btree \("status","updated_at"\)/,
    );
  });

  it("keeps 0031 direct-document keyset index DDL out of the journaled migration and CONCURRENTLY in its phase", () => {
    const journaled = fs.readFileSync(
      path.join(DRIZZLE, "0031_documents_live_key_id_index.sql"),
      "utf8",
    );
    expect(statements(journaled)).toEqual([]);

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent/0031_documents_live_key_id_index.sql"),
      "utf8",
    );
    const concurrentStatements = statements(concurrent);
    expect(concurrentStatements).toHaveLength(1);
    expect(concurrentStatements[0]).toMatch(
      /^CREATE INDEX CONCURRENTLY IF NOT EXISTS "documents_live_key_id_idx" ON "documents" USING btree \("org_id","environment","key" COLLATE "C","id"\)/,
    );
  });

  it("keeps 0032 catalog keyset indexes out of the journaled migration and CONCURRENTLY in their phase", () => {
    const journaled = fs.readFileSync(
      path.join(DRIZZLE, "0032_content_scope_keyset_indexes.sql"),
      "utf8",
    );
    expect(statements(journaled)).toEqual([]);

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent/0032_content_scope_keyset_indexes.sql"),
      "utf8",
    );
    const concurrentStatements = statements(concurrent);
    expect(concurrentStatements).toHaveLength(2);
    for (const statement of concurrentStatements) {
      expect(statement).toMatch(/^CREATE INDEX CONCURRENTLY IF NOT EXISTS/);
    }
    expect(concurrent).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "content_collections_org_slug_c_id_idx" ON "content_collections" USING btree ("org_id","slug" COLLATE "C","id")',
    );
    expect(concurrent).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "content_teams_org_slug_c_idx" ON "content_teams" USING btree ("org_id","slug" COLLATE "C")',
    );
  });

  it("keeps the 0033 template-key backfill journaled and builds its unique index CONCURRENTLY", () => {
    const journaled = fs.readFileSync(
      path.join(DRIZZLE, "0033_notification_template_live_key_unique.sql"),
      "utf8",
    );
    const journaledStatements = statements(journaled);
    expect(journaledStatements).toHaveLength(2);
    for (const statement of journaledStatements) {
      expect(statement).toMatch(/^UPDATE\b/i);
    }
    expect(journaledStatements.join("\n")).not.toMatch(/CREATE (?:UNIQUE )?INDEX/i);
    const btrimCharset =
      "U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF'";
    expect(journaledStatements.join("\n")).toContain(
      `lower(btrim("data"->>'template_key', ${btrimCharset}))`,
    );
    expect(journaledStatements.join("\n")).toContain(
      `btrim("data"->>'template_key', ${btrimCharset}) <> ''`,
    );

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent", "0033_notification_template_live_key_unique.sql"),
      "utf8",
    );
    const concurrentStatements = statements(concurrent);
    expect(concurrentStatements).toHaveLength(1);
    expect(concurrentStatements[0]).toMatch(
      /^CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "documents_notification_email_live_key_unique" ON "documents" USING btree \(/,
    );
    expect(concurrentStatements[0]).toContain(
      `"org_id",lower(btrim("data"->>'template_key', ${btrimCharset}))`,
    );
    expect(concurrentStatements[0]).toContain(`"type" = 'notification_email'`);
    expect(concurrentStatements[0]).toContain(`"environment" = 'live'`);
    expect(concurrentStatements[0]).toContain(`"status" <> 'archived'`);
    expect(concurrentStatements[0]).toContain(
      `btrim("documents"."data"->>'template_key', ${btrimCharset}) <> ''`,
    );
  });

  it("dedupes case-variant provider names before building the 0035 case-insensitive unique indexes", () => {
    const journaled = fs.readFileSync(
      path.join(DRIZZLE, "0035_llm_provider_name_ci_unique.sql"),
      "utf8",
    );
    const journaledStatements = statements(journaled);
    expect(journaledStatements).toHaveLength(2);
    for (const statement of journaledStatements) {
      expect(statement).toMatch(/^UPDATE\b/i);
      expect(statement).toContain("row_number() OVER (");
      expect(statement).toContain(`rtrim(left(p."name", 37)) || ' [dup ' || p."id"::text || ']'`);
    }
    const journaledSql = journaledStatements.join("\n");
    expect(journaledSql).not.toMatch(/CREATE (?:UNIQUE )?INDEX/i);
    expect(journaledSql).toContain(`PARTITION BY lower("name")`);
    expect(journaledSql).toContain('WHERE "org_id" IS NULL');
    expect(journaledSql).toContain('PARTITION BY "org_id", lower("name")');
    expect(journaledSql).toContain('WHERE "org_id" IS NOT NULL');
    expect(journaledSql).toContain('ORDER BY "created_at" ASC, "id" ASC');

    const concurrent = fs.readFileSync(
      path.join(DRIZZLE, "concurrent", "0035_llm_provider_name_ci_unique.sql"),
      "utf8",
    );
    const concurrentStatements = statements(concurrent);
    expect(concurrentStatements).toHaveLength(2);
    for (const statement of concurrentStatements) {
      expect(statement).toMatch(/^CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS/i);
    }
    expect(concurrentStatements[0]).toContain(
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "llm_providers_platform_name_ci_unique" ON "llm_providers" USING btree (lower("name")) WHERE "llm_providers"."org_id" is null',
    );
    expect(concurrentStatements[1]).toContain(
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "llm_providers_org_name_ci_unique" ON "llm_providers" USING btree ("org_id",lower("name")) WHERE "llm_providers"."org_id" is not null',
    );
  });

  it("fails loudly when the expected concurrent-index directory is missing", () => {
    expect(() => listConcurrentSqlFiles(path.join(ROOT, "does-not-exist-concurrent"))).toThrow(
      /expected the concurrent-index directory/,
    );
  });

  it("rejects concurrent statements that cannot be verified by index name", () => {
    expect(() => parseConcurrentIndexStatement("ALTER TABLE documents ADD COLUMN x int;")).toThrow(
      /unsupported concurrent-index statement/,
    );
    expect(() => parseConcurrentIndexStatement("DROP TABLE documents;")).toThrow(
      /unsupported concurrent-index statement/,
    );
  });
});
