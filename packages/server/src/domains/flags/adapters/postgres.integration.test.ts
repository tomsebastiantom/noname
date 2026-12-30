/**
 * Real Postgres proof for flag list/count/search/cursor queries. Skipped unless DATABASE_URL
 * points at a migrated database; run through the explicit DB gate so it cannot pass as skipped:
 *   DATABASE_URL=... bun run test:db packages/server/src/domains/flags/adapters/postgres.integration.test.ts
 * Seeds isolated orgs and removes its own rows in afterAll.
 */
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { DomainError } from "../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../platform/org";
import { registerFlagCrudRoutes } from "../http/routes/crud";
import { createFlagOffValue } from "../flag-validation";
import { flags } from "../schema";
import { createFlagService } from "../service";
import { createPostgresFlagStorage } from "./postgres";

const { denyUnless } = vi.hoisted(() => ({ denyUnless: vi.fn() }));
vi.mock("../../auth/http/middleware", () => ({ denyUnless }));

const databaseUrl = process.env.DATABASE_URL;
const prefix = `it-flags-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const orgA = `${prefix}-a`;
const orgB = `${prefix}-b`;
const orgWalk = `${prefix}-walk`;
const SCHEMA_A = "00000000-0000-4000-8000-000000000001";
const SCHEMA_B = "00000000-0000-4000-8000-000000000002";
const codec = createCursorCodec({ keys: [{ version: "test", secret: "s".repeat(32) }] });

type SeedFlag = {
  key: string;
  type: "boolean" | "multivariate" | "percentage";
  description?: string;
  status?: "active" | "inactive" | "archived";
  schemaId?: string | null;
  defaultValue?: unknown;
};

type FlagPage = { items: { key: string }[]; nextCursor: string | null };

describe.skipIf(!databaseUrl)("flags list/count against a real Postgres database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresFlagStorage>;

  async function insertFlags(orgId: string, rows: SeedFlag[]): Promise<void> {
    await db.insert(flags).values(
      rows.map((row) => ({
        orgId,
        key: row.key,
        type: row.type,
        description: row.description ?? "",
        defaultValue: row.defaultValue ?? false,
        offValue: createFlagOffValue(row.type, row.defaultValue ?? false, undefined),
        targeting: [],
        status: row.status ?? "active",
        schemaId: row.schemaId ?? null,
      })),
    );
  }

  async function listAndCount(
    orgId: string,
    filters: Parameters<ReturnType<typeof createPostgresFlagStorage>["listPage"]>[1],
  ): Promise<string[]> {
    const rows = await storage.listPage(orgId, filters, { limit: 200, position: null });
    expect(await storage.count(orgId, filters)).toBe(rows.length);
    return rows.map((row) => row.key);
  }

  function routesFor(orgId: string) {
    const service = createFlagService(storage, { cursorCodec: codec });
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set(ORG_ID_KEY, orgId);
      await next();
    });
    registerFlagCrudRoutes(routes, { service, cursorCodec: codec });
    routes.onError((error, c) =>
      error instanceof DomainError
        ? c.json({ code: error.code, error: error.message }, error.httpStatus)
        : c.json({ code: "UNEXPECTED" }, 500),
    );
    return routes;
  }

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresFlagStorage(db);
    denyUnless.mockResolvedValue(undefined);

    await insertFlags(orgA, [
      {
        key: "alpha_checkout",
        type: "boolean",
        description: "Alpha rollout",
        schemaId: SCHEMA_A,
        defaultValue: true,
      },
      {
        key: "beta_describe",
        type: "multivariate",
        description: "ALPHA description",
        status: "inactive",
        defaultValue: "control",
      },
      {
        key: "literal_50",
        type: "percentage",
        description: "50% of_matches\\here",
        defaultValue: false,
      },
      {
        key: "zeta_archived",
        type: "multivariate",
        description: "Gamma",
        status: "archived",
        schemaId: SCHEMA_B,
        defaultValue: "control",
      },
    ]);
    await insertFlags(orgB, [
      {
        key: "alpha_other",
        type: "boolean",
        description: "Alpha other",
        defaultValue: false,
      },
    ]);
    await insertFlags(
      orgWalk,
      Array.from({ length: 1050 }, (_, index) => ({
        key: `walk_${String(index).padStart(4, "0")}`,
        type: "boolean" as const,
        description: "Walk flag",
        defaultValue: false,
      })),
    );
  });

  afterAll(async () => {
    const pattern = `${prefix}-%`;
    const cleanup = [
      sql`delete from flag_evaluations where org_id like ${pattern}`,
      sql`delete from flag_revisions where org_id like ${pattern}`,
      sql`delete from flags where org_id like ${pattern}`,
    ];
    try {
      const results = await Promise.allSettled(cleanup.map((statement) => db.execute(statement)));
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
    } finally {
      await db.$client.end({ timeout: 5 });
    }
  });

  it("agrees on list/count for search, status, type, schema and tenant filters in real SQL", async () => {
    expect(await listAndCount(orgA, {})).toEqual([
      "alpha_checkout",
      "beta_describe",
      "literal_50",
      "zeta_archived",
    ]);
    expect(await listAndCount(orgA, { q: "ALPHA" })).toEqual(["alpha_checkout", "beta_describe"]);
    expect(await listAndCount(orgA, { q: "  alpha  " })).toEqual([
      "alpha_checkout",
      "beta_describe",
    ]);
    expect(await listAndCount(orgA, { q: "50%" })).toEqual(["literal_50"]);
    expect(await listAndCount(orgA, { q: "Alpha%rollout" })).toEqual([]);
    expect(await listAndCount(orgA, { q: "Alpha_rollout" })).toEqual([]);
    expect(await listAndCount(orgA, { q: "of_matches\\here" })).toEqual(["literal_50"]);
    expect(await listAndCount(orgA, { q: "ofMatches" })).toEqual([]);
    expect(await listAndCount(orgA, { q: "alphaXcheckout" })).toEqual([]);

    expect(await listAndCount(orgA, { status: "active" })).toEqual([
      "alpha_checkout",
      "literal_50",
    ]);
    expect(await listAndCount(orgA, { status: "inactive" })).toEqual(["beta_describe"]);
    expect(await listAndCount(orgA, { status: "archived" })).toEqual(["zeta_archived"]);
    expect(await listAndCount(orgA, { type: "boolean" })).toEqual(["alpha_checkout"]);
    expect(await listAndCount(orgA, { type: "multivariate" })).toEqual([
      "beta_describe",
      "zeta_archived",
    ]);
    expect(await listAndCount(orgA, { type: "percentage" })).toEqual(["literal_50"]);

    expect(await listAndCount(orgA, { schemaId: null })).toEqual(["beta_describe", "literal_50"]);
    expect(await listAndCount(orgA, { schemaId: "" })).toEqual(["beta_describe", "literal_50"]);
    expect(await listAndCount(orgA, { schemaId: SCHEMA_A })).toEqual(["alpha_checkout"]);
    expect(await listAndCount(orgA, { schemaId: SCHEMA_B })).toEqual(["zeta_archived"]);
    expect(await listAndCount(orgA, { q: "alpha", status: "active" })).toEqual(["alpha_checkout"]);
    expect(await listAndCount(orgA, { q: "alpha", status: "inactive" })).toEqual(["beta_describe"]);

    expect(await listAndCount(orgB, {})).toEqual(["alpha_other"]);
    expect(await listAndCount(orgB, { q: "alpha" })).toEqual(["alpha_other"]);
    expect(await listAndCount(orgA, { q: "other" })).toEqual([]);
  });

  it("maps wire filters through the real routes into Postgres for schemaId and literal search", async () => {
    const routes = routesFor(orgA);

    const unscoped = await routes.request("/?schemaId=&q=alpha");
    expect(unscoped.status).toBe(200);
    const unscopedPage = (await unscoped.json()) as { data: FlagPage };
    expect(unscopedPage.data.items.map((item) => item.key)).toEqual(["beta_describe"]);
    const unscopedCount = await routes.request("/count?schemaId=&q=alpha");
    expect(unscopedCount.status).toBe(200);
    expect(((await unscopedCount.json()) as { data: { total: number } }).data.total).toBe(1);

    const scoped = await routes.request(`/?schemaId=${SCHEMA_A}&q=alpha`);
    expect(scoped.status).toBe(200);
    const scopedPage = (await scoped.json()) as { data: FlagPage };
    expect(scopedPage.data.items.map((item) => item.key)).toEqual(["alpha_checkout"]);
    const scopedCount = await routes.request(`/count?schemaId=${SCHEMA_A}&q=alpha`);
    expect(scopedCount.status).toBe(200);
    expect(((await scopedCount.json()) as { data: { total: number } }).data.total).toBe(1);

    const literal = await routes.request("/?q=50%25");
    expect(literal.status).toBe(200);
    const literalPage = (await literal.json()) as { data: FlagPage };
    expect(literalPage.data.items.map((item) => item.key)).toEqual(["literal_50"]);
    const literalCount = await routes.request("/count?q=50%25");
    expect(literalCount.status).toBe(200);
    expect(((await literalCount.json()) as { data: { total: number } }).data.total).toBe(1);

    const percentNegative = await routes.request("/?q=Alpha%25rollout");
    expect(percentNegative.status).toBe(200);
    const percentPage = (await percentNegative.json()) as { data: FlagPage };
    expect(percentPage.data.items).toEqual([]);

    const underscoreNegative = await routes.request("/?q=Alpha_rollout");
    expect(underscoreNegative.status).toBe(200);
    const underscorePage = (await underscoreNegative.json()) as { data: FlagPage };
    expect(underscorePage.data.items).toEqual([]);
  });

  it("walks 1,050 flags with real keyset pagination and rejects a mismatched-filter cursor", async () => {
    const routes = routesFor(orgWalk);
    const seen: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null = null;
    do {
      const response = await routes.request(
        `/?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { data: FlagPage };
      pageSizes.push(body.data.items.length);
      seen.push(...body.data.items.map((item) => item.key));
      cursor = body.data.nextCursor;
    } while (cursor);

    const expected = Array.from(
      { length: 1050 },
      (_, index) => `walk_${String(index).padStart(4, "0")}`,
    );
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(1050);
    expect(pageSizes).toEqual([200, 200, 200, 200, 200, 50]);

    const count = await routes.request("/count");
    expect(count.status).toBe(200);
    expect(((await count.json()) as { data: { total: number } }).data.total).toBe(1050);

    const first = await routes.request("/?q=walk_01&limit=5");
    expect(first.status).toBe(200);
    const firstPage = (await first.json()) as { data: FlagPage };
    expect(firstPage.data.nextCursor).not.toBeNull();
    const cursorValue = firstPage.data.nextCursor ?? "";
    for (const changed of [
      { label: "q", query: "q=walk_02" },
      { label: "status", query: "q=walk_01&status=inactive" },
      { label: "type", query: "q=walk_01&type=multivariate" },
      { label: "schema", query: `q=walk_01&schemaId=${SCHEMA_A}` },
    ]) {
      const wrong = await routes.request(
        `/?${changed.query}&limit=5&cursor=${encodeURIComponent(cursorValue)}`,
      );
      expect(wrong.status, changed.label).toBe(400);
      expect(((await wrong.json()) as { code: string }).code, changed.label).toBe("INVALID_CURSOR");
    }
  });
});
