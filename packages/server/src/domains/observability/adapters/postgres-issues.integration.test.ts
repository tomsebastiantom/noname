import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import type { ErrorOccurrenceRecord } from "../ports";
import { errorIssues } from "../schema";
import { createPostgresErrorIssueStore } from "./postgres-issues";

const databaseUrl = process.env.DATABASE_URL;
const ORG_BASE = `l163-errors-${randomUUID()}`;

function issueId(seed: string): string {
  return seed
    .repeat(64)
    .slice(0, 64)
    .toLowerCase()
    .replace(/[^a-f0-9]/g, "a");
}

function occurrence(
  org: string,
  id: string,
  timestamp: Date,
  overrides: Partial<ErrorOccurrenceRecord> = {},
): ErrorOccurrenceRecord {
  return {
    occurrenceId: randomUUID(),
    issueId: issueId(id),
    orgId: org,
    userId: "user-1",
    sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    traceId: "",
    spanId: "",
    requestId: "",
    timestamp,
    service: "web",
    source: "browser",
    route: "/checkout",
    type: "unhandled",
    httpStatus: null,
    message: "Payment failed 42",
    stack: "",
    breadcrumbs: [],
    tags: {},
    url: null,
    userAgent: null,
    count: 1,
    release: "r1",
    environment: "test",
    ...overrides,
  };
}

describe.skipIf(!databaseUrl)("error issue catalog against a real database", () => {
  let db: Database;
  let store: ReturnType<typeof createPostgresErrorIssueStore>;
  const orgs: string[] = [];

  /** Each test gets its own org so repeated issue ids cannot leak between cases. */
  function uniqueOrg(): string {
    const org = `${ORG_BASE}-${orgs.length + 1}`;
    orgs.push(org);
    return org;
  }

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createPostgresErrorIssueStore(db);
  });

  afterAll(async () => {
    for (const org of orgs) {
      await db.delete(errorIssues).where(eq(errorIssues.orgId, org));
    }
    await db.$client.end({ timeout: 5 });
  });

  it("stores state and reopens resolved, respects a live snooze, and reopens an expired snooze", async () => {
    const org = uniqueOrg();
    const id = "1";
    const now = new Date();
    const t1 = new Date(now.getTime() - 3 * 60 * 60 * 1000);
    const t2 = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const t3 = new Date(now.getTime() - 60 * 60 * 1000);
    await store.upsertFromOccurrence(occurrence(org, id, t1, { release: "r1" }), now);
    let row = await store.get(org, issueId(id), now);
    expect(row).toMatchObject({
      orgId: org,
      issueId: issueId(id),
      status: "open",
      snoozedUntil: null,
      firstRelease: "r1",
      lastRelease: "r1",
      title: "Payment failed 42",
      type: "unhandled",
      route: "/checkout",
      service: "web",
    });

    await store.updateStatus(org, issueId(id), { status: "resolved", snoozedUntil: null }, now);
    row = await store.get(org, issueId(id), now);
    expect(row?.status).toBe("resolved");

    await store.upsertFromOccurrence(
      occurrence(org, id, t2, { release: "r2", message: "Payment failed 99" }),
      now,
    );
    row = await store.get(org, issueId(id), now);
    expect(row).toMatchObject({
      status: "open",
      firstSeen: t1,
      lastSeen: t2,
      firstRelease: "r1",
      lastRelease: "r2",
      title: "Payment failed 99",
    });

    const snoozeUntil = new Date(now.getTime() + 60 * 60 * 1000);
    await store.updateStatus(
      org,
      issueId(id),
      { status: "snoozed", snoozedUntil: snoozeUntil },
      now,
    );
    await store.upsertFromOccurrence(occurrence(org, id, t3, { release: "r3" }), now);
    row = await store.get(org, issueId(id), now);
    expect(row).toMatchObject({
      status: "snoozed",
      snoozedUntil: snoozeUntil,
      lastSeen: t3,
      lastRelease: "r3",
    });

    await store.updateStatus(
      org,
      issueId(id),
      { status: "snoozed", snoozedUntil: new Date(now.getTime() - 1000) },
      now,
    );
    row = await store.get(org, issueId(id), now);
    expect(row?.status).toBe("open");
    await store.upsertFromOccurrence(
      occurrence(org, id, new Date(now.getTime() - 30 * 60 * 1000), { release: "r4" }),
      now,
    );
    row = await store.get(org, issueId(id), now);
    expect(row?.status).toBe("open");
    expect(row?.lastRelease).toBe("r4");
  });

  it("pages/filters/search in Postgres and updates status without crossing tenants", async () => {
    const org = uniqueOrg();
    const now = new Date();
    const base = now.getTime() - 10 * 60 * 60 * 1000;
    const ids = ["2", "3", "4"];
    for (const [index, id] of ids.entries()) {
      await store.upsertFromOccurrence(
        occurrence(org, id, new Date(base + index * 60 * 60 * 1000), {
          release: index === 0 ? "r1" : "r2",
          service: index === 2 ? "api" : "web",
          type: index === 1 ? "ApiError" : "unhandled",
          route: index === 1 ? "/api/orders" : "/checkout",
          message: index === 1 ? "Cart recalculate 500" : `Payment failed ${index}`,
        }),
        now,
      );
    }

    const first = await store.list({ orgId: org }, { limit: 2, position: null }, now);
    expect(first).toHaveLength(2);
    const second = await store.list(
      { orgId: org },
      {
        limit: 2,
        position: { lastSeen: first[1]!.lastSeen.toISOString(), issueId: first[1]!.issueId },
      },
      now,
    );
    expect([...first, ...second].map((row) => row.issueId)).toEqual([
      issueId("4"),
      issueId("3"),
      issueId("2"),
    ]);
    expect(new Set([...first, ...second].map((row) => row.issueId)).size).toBe(3);

    const filtered = await store.list(
      { orgId: org, q: "CART", release: "r2" },
      { limit: 10, position: null },
      now,
    );
    expect(filtered.map((row) => row.issueId)).toEqual([issueId("3")]);

    const typed = await store.list(
      { orgId: org, type: "ApiError" },
      { limit: 10, position: null },
      now,
    );
    expect(typed.map((row) => row.issueId)).toEqual([issueId("3")]);

    const webOnly = await store.list(
      { orgId: org, service: "web" },
      { limit: 10, position: null },
      now,
    );
    expect(webOnly.map((row) => row.issueId)).toEqual([issueId("3"), issueId("2")]);

    const otherOrg = await store.list(
      { orgId: `${org}-missing` },
      { limit: 10, position: null },
      now,
    );
    expect(otherOrg).toEqual([]);
    expect(await store.get(`${org}-missing`, issueId("2"), now)).toBeNull();

    const updated = await store.updateStatus(
      org,
      issueId("2"),
      { status: "resolved", snoozedUntil: null },
      now,
    );
    expect(updated?.status).toBe("resolved");
    const resolved = await store.list(
      { orgId: org, status: "resolved" },
      { limit: 10, position: null },
      now,
    );
    expect(resolved.map((row) => row.issueId)).toEqual([issueId("2")]);

    // The release filter is the current/latest release: id "2" was first seen in r1 but its latest
    // occurrence is r1 only, so a later occurrence in r2 moves the filter value to r2.
    await store.upsertFromOccurrence(
      occurrence(org, "2", new Date(base + 3 * 60 * 60 * 1000), { release: "r2" }),
      now,
    );
    const currentRelease = await store.list(
      { orgId: org, release: "r2" },
      { limit: 10, position: null },
      now,
    );
    expect(currentRelease.map((row) => row.issueId).sort()).toEqual(
      [issueId("2"), issueId("3"), issueId("4")].sort(),
    );
    const oldRelease = await store.list(
      { orgId: org, release: "r1" },
      { limit: 10, position: null },
      now,
    );
    expect(oldRelease).toEqual([]);
  });

  it("ensureFromOccurrence creates a missing issue row but never updates an existing one", async () => {
    const org = uniqueOrg();
    const now = new Date();
    const t1 = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const t2 = new Date(now.getTime() - 30 * 60 * 1000);

    await store.ensureFromOccurrence(occurrence(org, "5", t1), now);
    const created = await store.get(org, issueId("5"), now);
    expect(created).toMatchObject({ status: "open", firstSeen: t1, lastSeen: t1 });

    await store.updateStatus(org, issueId("5"), { status: "resolved", snoozedUntil: null }, now);
    await store.ensureFromOccurrence(
      occurrence(org, "5", t2, { release: "r9", message: "Different retry title" }),
      now,
    );
    const preserved = await store.get(org, issueId("5"), now);
    expect(preserved).toMatchObject({
      status: "resolved",
      firstSeen: t1,
      lastSeen: t1,
      lastRelease: "r1",
      title: "Payment failed 42",
    });
  });
});
