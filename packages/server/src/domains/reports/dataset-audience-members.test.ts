import { describe, expect, it } from "vitest";
import type {
  AudienceMemberQuery,
  AudienceMemberRow,
  AudienceMemberRowSource,
} from "../audiences/read-audience-member-rows";
import { AUDIENCE_MEMBERS_DATASET, createAudienceMembersDataset } from "./dataset-audience-members";

/**
 * `audiences.members` — one row per contact (RFC-REPORTS-001 §5), behind `tenant:manage` because the file *is* the
 * contact list.
 */
const ROW: AudienceMemberRow = {
  userId: "user-1",
  audienceKey: "vip",
  assignedAt: new Date("2026-11-20T09:00:00.000Z"),
  expiresAt: null,
  revokedAt: null,
  definitionVersion: 3,
  sourceActivityId: "activity-9",
};

function source(
  rows: AudienceMemberRow[] = [ROW],
  audience: { key: string; status: string; activeVersion: number | null } | null = {
    key: "vip",
    status: "active",
    activeVersion: 3,
  },
): AudienceMemberRowSource & { calls: AudienceMemberQuery[] } {
  const calls: AudienceMemberQuery[] = [];
  return {
    calls,
    async audience() {
      return audience;
    },
    async rows(query) {
      calls.push(query);
      return rows.slice(0, query.limit);
    },
  };
}

const NOW = new Date("2026-12-05T00:00:00.000Z");

describe("audiences.members dataset", () => {
  it("declares tenant:manage, the high PII class, its cap and its closed filters", async () => {
    const dataset = createAudienceMembersDataset(source(), { now: () => NOW });
    expect(dataset.key).toBe(AUDIENCE_MEMBERS_DATASET);
    expect(dataset.permission).toBe("tenant:manage");
    expect(dataset.pii).toBe("high");
    expect(dataset.maxRows).toBe(25_000);

    const spec = await dataset.resolve("org-1", { audienceKey: "vip" });
    expect(spec.filters).toEqual({ audienceKey: "vip", state: "active" });
    expect(spec.columns).toHaveLength(7);
  });

  it("requires an audience key and refuses one that does not exist in the org", async () => {
    const dataset = createAudienceMembersDataset(source(), { now: () => NOW });
    await expect(dataset.resolve("org-1", {})).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
    });

    const unknown = createAudienceMembersDataset(source([], null), { now: () => NOW });
    // An empty file for a typo reads as "this audience has no members" — a wrong answer to a real question.
    await expect(unknown.resolve("org-1", { audienceKey: "vip" })).rejects.toThrow(
      /does not name an audience/,
    );
  });

  it("refuses a state outside the closed set", async () => {
    const dataset = createAudienceMembersDataset(source(), { now: () => NOW });
    await expect(
      dataset.resolve("org-1", { audienceKey: "vip", state: "deleted" }),
    ).rejects.toThrow(/must be one of active, all/);
  });

  it("writes the membership row with an offset on every timestamp and an empty cell for a null", async () => {
    const rows = source([
      ROW,
      {
        ...ROW,
        userId: "user-2",
        expiresAt: new Date("2027-01-01T00:00:00.000Z"),
        revokedAt: new Date("2026-11-28T12:00:00.000Z"),
      },
    ]);
    const dataset = createAudienceMembersDataset(rows, { now: () => NOW });
    const spec = await dataset.resolve("org-1", { audienceKey: "vip", state: "all" });

    const file = await dataset.rows("org-1", spec, 3);

    expect(file.headers).toEqual([
      "Member",
      "Audience",
      "Assigned at",
      "Expires at",
      "Revoked at",
      "Definition version",
      "Source activity",
    ]);
    expect(file.rows).toEqual([
      ["user-1", "vip", "2026-11-20T09:00:00+00:00", "", "", "3", "activity-9"],
      [
        "user-2",
        "vip",
        "2026-11-20T09:00:00+00:00",
        "2027-01-01T00:00:00+00:00",
        "2026-11-28T12:00:00+00:00",
        "3",
        "activity-9",
      ],
    ]);
    // One instant for the whole page: a row cannot be active in the query and expired by the time the next one is read.
    expect(rows.calls[0]?.asOf).toEqual(NOW);
    expect(rows.calls[0]?.state).toBe("all");
  });

  it("refuses with 503 when composition did not wire its read port", async () => {
    const dataset = createAudienceMembersDataset(null);
    await expect(dataset.resolve("org-1", { audienceKey: "vip" })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
    });
  });
});
