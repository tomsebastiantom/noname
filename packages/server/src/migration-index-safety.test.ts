import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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
