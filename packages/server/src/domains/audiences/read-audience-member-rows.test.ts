import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createPostgresAudienceMemberRowSource } from "./read-audience-member-rows";

/**
 * The `active` predicate is a security boundary: an export labelled "who is in this audience" must not include revoked or
 * expired members. It used to be two drizzle conditions pushed through `or(...)`, which returns `SQL | undefined` — a
 * branch that dropped the undefined value would silently widen the file. It is one SQL expression now, and the boundary
 * is **exclusive**: a membership that expires exactly at `asOf` is no longer active at `asOf`.
 *
 * Rendered with drizzle's own dialect, so this pins the statement that would be sent rather than which helper was called.
 */
const AS_OF = new Date("2026-12-05T00:00:00.000Z");

function capturedWhere() {
  const captured: { where?: unknown; table?: unknown; limit?: number } = {};
  const chain = {
    from: (table: unknown) => {
      captured.table = table;
      return {
        where: (condition: unknown) => {
          captured.where = condition;
          return {
            orderBy: () => ({
              limit: (limit: number) => {
                captured.limit = limit;
                return Promise.resolve([]);
              },
            }),
          };
        },
      };
    },
  };
  const db = { select: () => chain };
  return { captured, source: createPostgresAudienceMemberRowSource(db as never) };
}

describe("audiences.members read port", () => {
  it("pins the active predicate: revoked, unexpired-or-later, and an exclusive expiry bound", async () => {
    const { captured, source } = capturedWhere();

    await source.rows({
      orgId: "org-1",
      audienceKey: "vip",
      state: "active",
      asOf: AS_OF,
      from: null,
      to: null,
      limit: 10_001,
    });

    const statement = new PgDialect().sqlToQuery(captured.where as never);
    expect(statement.sql).toContain('"audience_assignments"."org_id" = $1');
    expect(statement.sql).toContain('"audience_assignments"."audience_key" = $2');
    expect(statement.sql).toContain('"audience_assignments"."revoked_at" is null');
    expect(statement.sql).toContain('"audience_assignments"."expires_at" is null');
    // Strictly greater: expiring exactly at `asOf` is already inactive.
    expect(statement.sql).toContain('"audience_assignments"."expires_at" > $3');
    expect(statement.sql).not.toContain(">=");
    expect(statement.params).toEqual(["org-1", "vip", AS_OF]);
  });

  it("drops the active predicate only for the audit view, and never the tenant or audience clauses", async () => {
    const { captured, source } = capturedWhere();

    await source.rows({
      orgId: "org-1",
      audienceKey: "vip",
      state: "all",
      asOf: AS_OF,
      from: null,
      to: null,
      limit: 5,
    });

    const statement = new PgDialect().sqlToQuery(captured.where as never);
    expect(statement.sql).toContain('"audience_assignments"."org_id" = $1');
    expect(statement.sql).toContain('"audience_assignments"."audience_key" = $2');
    expect(statement.sql).not.toContain("revoked_at");
    expect(statement.params).toEqual(["org-1", "vip"]);
  });

  it("honours the caller's limit rather than clamping it to a cap it does not own", async () => {
    // A clamp here duplicated the dataset caps; the day one was raised past the clamp, the export would silently return
    // fewer rows than the caller asked for — the truncation the cap exists to make impossible.
    const { captured, source } = capturedWhere();
    await source.rows({
      orgId: "org-1",
      audienceKey: "vip",
      state: "active",
      asOf: AS_OF,
      from: null,
      to: null,
      limit: 40_001,
    });
    expect(captured.limit).toBe(40_001);
  });
});
