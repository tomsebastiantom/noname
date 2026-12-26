/**
 * Content-scope keyset behavior against a real Postgres.
 *
 * Skipped unless `DATABASE_URL` points at a database with `db:migrate` applied. It proves the two
 * things a unit SQL-string assertion cannot: the explicit `und-x-icu` case mapping matches non-ASCII
 * labels/slugs regardless of the database's default collation, and the C-ordered catalog keyset
 * walks astral/high-BMP slugs in UTF-8 byte order across a page boundary.
 *
 * Run (after `pnpm --filter @noname/server db:migrate`):
 *   pnpm test:db packages/server/src/domains/documents/adapters/content-scope.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { contentCollections, contentTeams } from "../schema";
import { createContentTeamScope } from "./content-scope";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-l108-scope-${randomUUID()}`;
const OTHER_ORG = `e2e-l108-scope-${randomUUID()}`;

describe.skipIf(!databaseUrl)("content-scope keysets against a real database", () => {
  let db: Database;
  let port: ReturnType<typeof createContentTeamScope>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    port = createContentTeamScope(db);
  });

  afterAll(async () => {
    await db.delete(contentCollections).where(eq(contentCollections.orgId, ORG));
    await db.delete(contentCollections).where(eq(contentCollections.orgId, OTHER_ORG));
    await db.delete(contentTeams).where(eq(contentTeams.orgId, ORG));
    await db.delete(contentTeams).where(eq(contentTeams.orgId, OTHER_ORG));
  });

  it("has the explicit ICU collation the search relies on", async () => {
    const rows = await db.execute(
      sql`select collname from pg_collation where collname = 'und-x-icu'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    const folded = await db.execute(
      sql`select lower('Éclair' collate "und-x-icu") as icu_lower, lower('Éclair' collate "C") as c_lower`,
    );
    expect(folded[0]?.icu_lower).toBe("éclair");
    // Under the ASCII-only C collation the same lower() keeps the accent uppercase: that is why
    // the search predicate names `und-x-icu` explicitly instead of inheriting the database default.
    expect(folded[0]?.c_lower).toBe("Éclair");
  });

  it("folds non-ASCII collection slugs/labels with the explicit ICU collation", async () => {
    await db.insert(contentCollections).values([
      { orgId: ORG, slug: "eclair-lower", label: "Éclair" },
      { orgId: ORG, slug: "Éclair-upper", label: "Second" },
      { orgId: ORG, slug: "athens", label: "ΑΘΗΝΑ" },
      { orgId: ORG, slug: "unrelated", label: "No match" },
    ]);

    const eAcute = await port.listCollectionsPage(ORG, {
      limit: 10,
      afterSlug: null,
      q: "é",
    });
    expect(eAcute.map((row) => row.slug)).toEqual(["eclair-lower", "Éclair-upper"]);

    const alpha = await port.listCollectionsPage(ORG, {
      limit: 10,
      afterSlug: null,
      q: "α",
    });
    expect(alpha.map((row) => row.slug)).toEqual(["athens"]);

    // Another tenant's rows are never part of the search.
    await db
      .insert(contentCollections)
      .values({ orgId: OTHER_ORG, slug: "eclair-foreign", label: "Éclair" });
    const foreign = await port.listCollectionsPage(OTHER_ORG, {
      limit: 10,
      afterSlug: null,
      q: "é",
    });
    expect(foreign.map((row) => row.slug)).toEqual(["eclair-foreign"]);
    const primary = await port.listCollectionsPage(ORG, {
      limit: 10,
      afterSlug: null,
      q: "é",
    });
    expect(primary.map((row) => row.slug)).toEqual(["eclair-lower", "Éclair-upper"]);
  });

  it("walks astral and high-BMP team slugs in C byte order across a page boundary", async () => {
    const slugs = ["😀", "\uE000", "éclair", "zeta"];
    await db
      .insert(contentTeams)
      .values(slugs.map((slug, index) => ({ orgId: ORG, slug, label: `Team ${index}` })));

    const expected = slugs
      .slice()
      .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
    const seen: string[] = [];
    let afterSlug: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await port.listTeamsPage(ORG, { limit: 2, afterSlug });
      seen.push(...page.map((row) => row.slug));
      const last = page[page.length - 1];
      if (!last || page.length <= 2) break;
      afterSlug = last.slug;
    }
    expect(seen).toEqual(expected);
  });
});
