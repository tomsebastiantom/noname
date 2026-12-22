import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyMigration, classifyMigrations } from "./classify";

/**
 * `SRV-DO-07`: two shapes were filed as harmless "expand" that are not.
 *
 * A `NOT NULL` column without a default either fails on a non-empty table or needs a backfill first, and a `CREATE INDEX` without
 * `CONCURRENTLY` holds a write lock for the build. Both now carry `unsafe: true` so a release gate can refuse them without parsing prose.
 * On the parent commit `classifyStatement` returns no `unsafe` field at all, so these fail to compile and the assertions fail.
 */
describe("unsafe migrations", () => {
  it("treats ADD COLUMN NOT NULL without a default as backfill, not expand", () => {
    const [statement] = classifyMigration(
      "0007.sql",
      'ALTER TABLE "flags" ADD COLUMN "region" text NOT NULL;',
    );

    expect(statement).toMatchObject({
      class: "backfill",
      unsafe: true,
      reason: "ADD COLUMN NOT NULL (needs DEFAULT or backfill)",
    });
  });

  it("classifies migration 0022's contract-release column as a safe expand", () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "packages/server/drizzle/0022_add_release_contract_release.sql"),
      "utf8",
    );
    const statements = classifyMigration("0022_add_release_contract_release.sql", sql);

    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({ class: "expand", unsafe: false });
  });

  it("keeps ADD COLUMN NOT NULL DEFAULT a safe expand", () => {
    const [statement] = classifyMigration(
      "0008.sql",
      'ALTER TABLE "flags" ADD COLUMN "region" text NOT NULL DEFAULT \'eu\';',
    );

    expect(statement).toMatchObject({ class: "expand", unsafe: false });
  });

  it("keeps ADD COLUMN with DEFAULT before NOT NULL a safe expand (Drizzle's generated order)", () => {
    const [statement] = classifyMigration(
      "0008b.sql",
      'ALTER TABLE "flags" ADD COLUMN "contract_release" boolean DEFAULT false NOT NULL;',
    );

    expect(statement).toMatchObject({ class: "expand", unsafe: false });
  });

  it("flags a NOT NULL column whose quoted identifier is literally default", () => {
    const [statement] = classifyMigration(
      "0008c.sql",
      'ALTER TABLE "flags" ADD COLUMN "default" text NOT NULL;',
    );

    expect(statement).toMatchObject({ class: "backfill", unsafe: true });
  });

  it("flags a mixed ALTER when one ADD COLUMN action has no default and another does", () => {
    const [statement] = classifyMigration(
      "0008d.sql",
      'ALTER TABLE "flags" ADD COLUMN "a" text NOT NULL, ADD COLUMN "b" text DEFAULT \'x\';',
    );

    expect(statement).toMatchObject({ class: "backfill", unsafe: true });
  });

  it("flags SET NOT NULL even when a safe ADD COLUMN shares the ALTER", () => {
    const [statement] = classifyMigration(
      "0008e.sql",
      'ALTER TABLE "flags" ADD COLUMN "a" text, ALTER COLUMN "b" SET NOT NULL;',
    );

    expect(statement).toMatchObject({
      class: "backfill",
      reason: "SET NOT NULL (needs backfill)",
      unsafe: true,
    });
  });

  it("flags a non-concurrent index build and accepts the concurrent one", () => {
    const [blocking] = classifyMigration(
      "0009.sql",
      'CREATE UNIQUE INDEX "flags_region" ON "flags" ("region");',
    );
    const [concurrent] = classifyMigration(
      "0010.sql",
      'CREATE UNIQUE INDEX CONCURRENTLY "flags_region" ON "flags" ("region");',
    );

    expect(blocking).toMatchObject({ unsafe: true, reason: "CREATE INDEX (not CONCURRENTLY)" });
    expect(concurrent).toMatchObject({ unsafe: false });
  });

  it("counts unsafe statements in the report", () => {
    const report = classifyMigrations([
      {
        file: "0011.sql",
        sql: [
          'ALTER TABLE "a" ADD COLUMN "b" text NOT NULL;',
          "--> statement-breakpoint",
          'CREATE INDEX "a_b" ON "a" ("b");',
          "--> statement-breakpoint",
          'ALTER TABLE "a" ADD COLUMN "c" text;',
        ].join("\n"),
      },
    ]);

    expect(report.unsafe).toBe(2);
    expect(report.destructive).toBe(0);
  });
});
