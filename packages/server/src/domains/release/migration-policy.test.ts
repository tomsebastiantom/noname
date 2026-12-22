import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConflictError } from "../../kernel/errors/domain-error";
import { assertMigrationsPromotable, migrationFilesFor } from "./migration-policy";
import type { ReleaseDTO, ReleaseState } from "./ports";

function releaseWith(ref: string, contractRelease = false): ReleaseDTO {
  const now = new Date();
  return {
    id: "r_1",
    orgId: "org-1",
    platformVersion: "v1",
    checksVersion: "c1",
    state: "ready" as ReleaseState,
    contractRelease,
    createdBy: "tom",
    createdAt: now,
    updatedAt: now,
    artifacts: [
      {
        id: "a-1",
        releaseId: "r_1",
        kind: "migration_set",
        ref,
        digest: "sha256:aaaaaaaa",
        createdAt: now,
      },
    ],
  };
}

function removeTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  } catch (error) {
    // Windows can hold a temp directory handle past the retry budget; the assertions are done.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    console.warn(`migration policy temp dir was not removed after EPERM: ${dir}`);
  }
}

describe("release migration policy", () => {
  it("allows an additive migration set", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-migrations-"));
    try {
      const file = join(dir, "0001_add.sql");
      writeFileSync(file, 'ALTER TABLE "flags" ADD COLUMN "summary" text;');

      expect(() => assertMigrationsPromotable(releaseWith(file))).not.toThrow();
    } finally {
      removeTempDir(dir);
    }
  });

  it("blocks a destructive migration set", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-migrations-"));
    try {
      const file = join(dir, "0002_drop.sql");
      writeFileSync(file, 'ALTER TABLE "flags" DROP COLUMN "description";');

      expect(() => assertMigrationsPromotable(releaseWith(file))).toThrow(ConflictError);
    } finally {
      removeTempDir(dir);
    }
  });

  it("allows a destructive migration set only when the release is explicitly marked as a contract release", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-migrations-"));
    try {
      const file = join(dir, "0002_drop.sql");
      writeFileSync(file, 'ALTER TABLE "flags" DROP COLUMN "description";');

      expect(() => assertMigrationsPromotable(releaseWith(file, true))).not.toThrow();
    } finally {
      removeTempDir(dir);
    }
  });

  it("leaves an additive migration set promotable on a contract release too", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-migrations-"));
    try {
      const file = join(dir, "0001_add.sql");
      writeFileSync(file, 'ALTER TABLE "flags" ADD COLUMN "summary" text;');

      expect(() => assertMigrationsPromotable(releaseWith(file, true))).not.toThrow();
    } finally {
      removeTempDir(dir);
    }
  });

  it("treats migration 0021 as the contract step after 0020, blocked until marked", () => {
    const ref = join(process.cwd(), "packages/server/drizzle/0021_drop_legacy_agent_approvals.sql");

    expect(() => assertMigrationsPromotable(releaseWith(ref))).toThrow(ConflictError);
    expect(() => assertMigrationsPromotable(releaseWith(ref, true))).not.toThrow();
  });

  it("does not block an unresolvable ref — it cannot be verified", () => {
    expect(migrationFilesFor(releaseWith("0042-0043"))).toEqual([]);
    expect(() => assertMigrationsPromotable(releaseWith("0042-0043"))).not.toThrow();
  });

  it("accepts a comma-separated migration set", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-migrations-"));
    try {
      const a = join(dir, "0003_expand.sql");
      const b = join(dir, "0004_backfill.sql");
      writeFileSync(a, 'ALTER TABLE "flags" ADD COLUMN "summary" text;');
      writeFileSync(b, 'UPDATE "flags" SET "summary" = "description";');

      expect(() => assertMigrationsPromotable(releaseWith(`${a},${b}`))).not.toThrow();
    } finally {
      removeTempDir(dir);
    }
  });
});
