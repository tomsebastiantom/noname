import { describe, expect, it } from "vitest";
import {
  createCursorCodec,
  InvalidCursorError,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";
import { createMemoryLlmStorage, usageRow } from "./testing/fixtures";
import {
  assertLlmUsageCursorPosition,
  LLM_USAGE_CURSOR_KIND,
  LLM_USAGE_SORT,
  type LlmUsageCursorPosition,
  listUsagePage,
  llmUsageFingerprint,
  resolveUsagePeriod,
  usageCursorLiteral,
} from "./usage";

/**
 * Domain-layer keyset pagination for the usage ledger (`createdAt DESC, id DESC`).
 *
 * The store returns at most `limit + 1` rows; `listUsagePage` builds the opaque cursor from the last
 * returned row only when an extra row exists, and binds it to the normalized filters + viewer scope
 * through the shared cursor codec (tampered, wrong-kind and wrong-query cursors are refused).
 */

const CODEC = createCursorCodec({
  keys: [{ version: "t", secret: "llm-usage-pagination-test-secret-32" }],
});

function seedRows() {
  return createMemoryLlmStorage({
    usage: [
      usageRow({
        id: "usage-1",
        orgId: "org-1",
        userId: "user-1",
        model: "gpt-a",
        credentialId: "cred-platform",
        funding: "platform",
        tokensIn: 10,
        tokensOut: 5,
        createdAt: new Date("2026-12-10T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-2",
        orgId: "org-1",
        userId: "user-1",
        model: "gpt-a",
        credentialId: "cred-platform",
        funding: "platform",
        tokensIn: 20,
        tokensOut: 10,
        createdAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-3",
        orgId: "org-1",
        userId: "user-2",
        model: "org-m",
        credentialId: "cred-byok",
        funding: "tenant",
        tokensIn: 30,
        tokensOut: 15,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-4",
        orgId: "org-1",
        userId: "user-2",
        model: "org-m",
        credentialId: "cred-byok",
        funding: "tenant",
        tokensIn: 40,
        tokensOut: 20,
        createdAt: new Date("2026-12-13T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-5",
        orgId: "org-1",
        userId: "user-3",
        model: "gpt-b",
        credentialId: "cred-platform",
        funding: "platform",
        tokensIn: 50,
        tokensOut: 25,
        createdAt: new Date("2026-12-14T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-other-org",
        orgId: "org-2",
        userId: "user-9",
        model: "other-m",
        credentialId: "cred-other",
        funding: "tenant",
        tokensIn: 999,
        tokensOut: 1,
        createdAt: new Date("2026-12-14T00:00:00.000Z"),
      }),
    ],
  });
}

function decodeCursor(token: string, fingerprint: string): LlmUsageCursorPosition {
  return assertLlmUsageCursorPosition(
    CODEC.decode(token, { kind: LLM_USAGE_CURSOR_KIND, fingerprint }),
  );
}

describe("usage keyset pagination (domain layer)", () => {
  it("pages newest-first with limit+1 and only emits a cursor when a continuation exists", async () => {
    const storage = seedRows();
    const fingerprint = llmUsageFingerprint({ orgId: "org-1" });

    const first = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 2, position: null },
      { codec: CODEC, fingerprint },
    );
    expect(first.items.map((row) => row.id)).toEqual(["usage-5", "usage-4"]);
    expect(first.nextCursor).not.toBeNull();
    expect(first.items[0]).toMatchObject({ createdAt: "2026-12-14T00:00:00.000Z" });

    const second = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 2, position: decodeCursor(first.nextCursor!, fingerprint) },
      { codec: CODEC, fingerprint },
    );
    expect(second.items.map((row) => row.id)).toEqual(["usage-3", "usage-2"]);
    expect(second.nextCursor).not.toBeNull();

    const third = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 2, position: decodeCursor(second.nextCursor!, fingerprint) },
      { codec: CODEC, fingerprint },
    );
    expect(third.items.map((row) => row.id)).toEqual(["usage-1"]);
    expect(third.nextCursor).toBeNull();

    // Other orgs never appear in the page.
    expect(JSON.stringify([first.items, second.items, third.items])).not.toContain(
      "usage-other-org",
    );
  });

  it("returns no cursor for an exactly-full final page or an empty page", async () => {
    const storage = seedRows();
    const fingerprint = llmUsageFingerprint({ orgId: "org-1" });
    const exact = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 5, position: null },
      { codec: CODEC, fingerprint },
    );
    expect(exact.items).toHaveLength(5);
    expect(exact.nextCursor).toBeNull();

    const empty = await listUsagePage(
      storage,
      { orgId: "org-1", period: "2026-11" },
      { limit: 5, position: null },
      { codec: CODEC, fingerprint: llmUsageFingerprint({ orgId: "org-1", period: "2026-11" }) },
    );
    expect(empty.items).toEqual([]);
    expect(empty.nextCursor).toBeNull();
  });

  it("breaks equal createdAt ties by id descending across the page boundary", async () => {
    const at = new Date("2026-12-12T00:00:00.000Z");
    const storage = createMemoryLlmStorage({
      usage: [
        usageRow({ id: "usage-a", orgId: "org-1", model: "gpt-a", createdAt: at }),
        usageRow({ id: "usage-m", orgId: "org-1", model: "gpt-a", createdAt: at }),
        usageRow({ id: "usage-z", orgId: "org-1", model: "gpt-a", createdAt: at }),
      ],
    });
    const fingerprint = llmUsageFingerprint({ orgId: "org-1" });
    const first = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 1, position: null },
      { codec: CODEC, fingerprint },
    );
    expect(first.items.map((row) => row.id)).toEqual(["usage-z"]);
    const second = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 1, position: decodeCursor(first.nextCursor!, fingerprint) },
      { codec: CODEC, fingerprint },
    );
    expect(second.items.map((row) => row.id)).toEqual(["usage-m"]);
    const third = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 1, position: decodeCursor(second.nextCursor!, fingerprint) },
      { codec: CODEC, fingerprint },
    );
    expect(third.items.map((row) => row.id)).toEqual(["usage-a"]);
    expect(third.nextCursor).toBeNull();
  });

  it("applies the filter to the page (funding, user, model, range) before the boundary", async () => {
    const storage = seedRows();
    const platformFilter = { orgId: "org-1", funding: "platform" as const };
    const platformFingerprint = llmUsageFingerprint(platformFilter);
    const platformPage = await listUsagePage(
      storage,
      platformFilter,
      { limit: 2, position: null },
      { codec: CODEC, fingerprint: platformFingerprint },
    );
    expect(platformPage.items.map((row) => row.id)).toEqual(["usage-5", "usage-2"]);
    const platformNext = await listUsagePage(
      storage,
      platformFilter,
      { limit: 2, position: decodeCursor(platformPage.nextCursor!, platformFingerprint) },
      { codec: CODEC, fingerprint: platformFingerprint },
    );
    expect(platformNext.items.map((row) => row.id)).toEqual(["usage-1"]);
    expect(platformNext.nextCursor).toBeNull();

    const rangeFilter = {
      orgId: "org-1",
      from: new Date("2026-12-11T00:00:00.000Z"),
      to: new Date("2026-12-12T00:00:00.000Z"),
    };
    const rangePage = await listUsagePage(
      storage,
      rangeFilter,
      { limit: 10, position: null },
      { codec: CODEC, fingerprint: llmUsageFingerprint(rangeFilter) },
    );
    expect(rangePage.items.map((row) => row.id)).toEqual(["usage-3", "usage-2"]);
  });

  it("binds the cursor to the fingerprint, kind and ciphertext", async () => {
    const storage = seedRows();
    const fingerprint = llmUsageFingerprint({ orgId: "org-1" });
    const first = await listUsagePage(
      storage,
      { orgId: "org-1" },
      { limit: 1, position: null },
      { codec: CODEC, fingerprint },
    );
    const token = first.nextCursor!;

    // Same codec, different query/view binding → wrong_query.
    expect(() =>
      CODEC.decode(token, {
        kind: LLM_USAGE_CURSOR_KIND,
        fingerprint: llmUsageFingerprint({ orgId: "org-1", scope: "own", userId: "user-1" }),
      }),
    ).toThrowError(InvalidCursorError);
    try {
      CODEC.decode(token, {
        kind: LLM_USAGE_CURSOR_KIND,
        fingerprint: llmUsageFingerprint({ orgId: "org-2" }),
      });
      expect.fail("expected a wrong_query failure");
    } catch (cause) {
      expect(cause).toBeInstanceOf(InvalidCursorError);
      expect((cause as InvalidCursorError).reason).toBe("wrong_query");
    }

    // Another collection kind → wrong_kind.
    try {
      CODEC.decode(token, { kind: "agents.tasks", fingerprint });
      expect.fail("expected a wrong_kind failure");
    } catch (cause) {
      expect((cause as InvalidCursorError).reason).toBe("wrong_kind");
    }

    // Tampered/truncated token → tampered or malformed; never page one.
    for (const tampered of [`${token}x`, "pc1", "not-a-cursor", ""]) {
      expect(() => CODEC.decode(tampered, { kind: LLM_USAGE_CURSOR_KIND, fingerprint })).toThrow(
        InvalidCursorError,
      );
    }
  });

  it("binds every filter field + the viewer scope into the fingerprint", () => {
    const base = llmUsageFingerprint({ orgId: "org-1" });
    expect(base).toBe(llmUsageFingerprint({ orgId: "org-1", scope: undefined }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", scope: "own", userId: "user-1" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", scope: "org" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-2" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", period: "2026-12" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", funding: "platform" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", userId: "user-1" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", credentialId: "cred-1" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", providerId: "prov-1" }));
    expect(base).not.toBe(llmUsageFingerprint({ orgId: "org-1", model: "gpt-a" }));
    expect(base).not.toBe(
      llmUsageFingerprint({ orgId: "org-1", from: new Date("2026-12-01T00:00:00.000Z") }),
    );
    expect(base).not.toBe(
      llmUsageFingerprint({ orgId: "org-1", to: new Date("2026-12-31T00:00:00.000Z") }),
    );
    // The sort is part of the binding and matches the keyset order.
    expect(LLM_USAGE_SORT).toBe("createdAt:desc,id:desc");
    expect(base).toBe(
      pageCursorFingerprint({
        filters: {
          orgId: "org-1",
          scope: null,
          period: null,
          from: null,
          to: null,
          userId: null,
          credentialId: null,
          providerId: null,
          funding: null,
          model: null,
        },
        sort: LLM_USAGE_SORT,
      }),
    );
  });

  it("rejects malformed decoded cursor positions", () => {
    for (const raw of [
      [],
      ["2026-12-12T00:00:00.000Z"],
      ["2026-12-12T00:00:00.000Z", ""],
      ["not-a-timestamp", "usage-1"],
      ["2026-12-12T00:00:00.000Z", 5],
      ["2026-12-12T00:00:00.000Z", "x".repeat(201)],
      ["2026-12-12T00:00:00.000Z", "usage-1", "extra"],
    ] as const) {
      expect(() => assertLlmUsageCursorPosition(raw), JSON.stringify(raw)).toThrow(
        InvalidCursorError,
      );
    }
    // Postgres microsecond literal and memory ISO literal are both accepted.
    expect(assertLlmUsageCursorPosition(["2026-12-12T00:00:00.123456", "usage-1"])).toEqual([
      "2026-12-12T00:00:00.123456",
      "usage-1",
    ]);
    expect(assertLlmUsageCursorPosition(["2026-12-12T00:00:00.123000Z", "usage-1"])).toEqual([
      "2026-12-12T00:00:00.123000Z",
      "usage-1",
    ]);
    expect(assertLlmUsageCursorPosition(["2026-12-12T00:00:00.000Z", "usage-1"])).toEqual([
      "2026-12-12T00:00:00.000Z",
      "usage-1",
    ]);
  });

  it("resolves ONE effective period per query: explicit period, none for a range, else now's UTC month", () => {
    const now = new Date("2026-12-15T12:00:00.000Z");
    expect(resolveUsagePeriod({}, now)).toBe("2026-12");
    expect(resolveUsagePeriod({ period: "2026-11" }, now)).toBe("2026-11");
    expect(resolveUsagePeriod({ from: new Date("2026-11-01T00:00:00.000Z") }, now)).toBeUndefined();
    expect(resolveUsagePeriod({ to: new Date("2026-11-30T00:00:00.000Z") }, now)).toBeUndefined();
    expect(
      resolveUsagePeriod(
        { from: new Date("2026-11-01T00:00:00.000Z"), to: new Date("2026-12-01T00:00:00.000Z") },
        now,
      ),
    ).toBeUndefined();
    // A month boundary changes the default period (the HTTP layer passes this into filters + cursor).
    expect(resolveUsagePeriod({}, new Date("2027-01-01T00:00:00.000Z"))).toBe("2027-01");
    // The cursor literal is a UTC microsecond literal regardless of the instant's ms precision.
    expect(usageCursorLiteral(new Date("2026-12-12T00:00:00.000Z"))).toBe(
      "2026-12-12T00:00:00.000000Z",
    );
  });

  it("listUsagePage reads the month from the supplied now when no period is given", async () => {
    const storage = createMemoryLlmStorage({
      usage: [
        usageRow({
          id: "usage-dec",
          orgId: "org-1",
          model: "gpt-a",
          period: "2026-12",
          createdAt: new Date("2026-12-12T00:00:00.000Z"),
        }),
        usageRow({
          id: "usage-jan",
          orgId: "org-1",
          model: "gpt-a",
          period: "2027-01",
          createdAt: new Date("2027-01-02T00:00:00.000Z"),
        }),
      ],
    });
    const january = await listUsagePage(
      storage,
      { orgId: "org-1", now: new Date("2027-01-15T00:00:00.000Z") },
      { limit: 10, position: null },
      {
        codec: CODEC,
        fingerprint: llmUsageFingerprint({ orgId: "org-1", period: "2027-01" }),
      },
    );
    expect(january.items.map((row) => row.id)).toEqual(["usage-jan"]);
    const december = await listUsagePage(
      storage,
      {
        orgId: "org-1",
        period: "2026-12",
        now: new Date("2027-01-15T00:00:00.000Z"),
      },
      { limit: 10, position: null },
      {
        codec: CODEC,
        fingerprint: llmUsageFingerprint({ orgId: "org-1", period: "2026-12" }),
      },
    );
    expect(december.items.map((row) => row.id)).toEqual(["usage-dec"]);
  });

  it("memory store returns at most limit+1 rows and respects the keyset", async () => {
    const storage = seedRows();
    const rows = await storage.listUsagePage(
      { orgId: "org-1" },
      { limit: 2, after: { at: "2026-12-12T00:00:00.000Z", id: "usage-3" } },
    );
    expect(rows.map((row) => row.id)).toEqual(["usage-2", "usage-1"]);
    expect(
      rows.every((row) =>
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(row.cursorCreatedAt),
      ),
    ).toBe(true);
  });
});
