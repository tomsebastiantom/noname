import { type CursorPage, MAX_PAGE_CURSOR_LENGTH, MAX_PAGE_LIMIT } from "@noname/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { handleDomainError } from "../errors/error-handler";
import {
  type CursorPosition,
  createCursorCodec,
  cursorCodecFromEnv,
  fetchCursorPageWithPrevious,
  InvalidCursorError,
  InvalidPageLimitError,
  PAGE_CURSOR_ACTIVE_KEY_ENV,
  PAGE_CURSOR_KEYS_ENV,
  pageCursorFingerprint,
  pageFromRows,
  parseLimitOffset,
  parsePageQuery,
  parsePageRequest,
  splitDirectedCursorPosition,
} from "./pagination";
import { ok } from "./respond";

const KEY = new Uint8Array(32).fill(11);
const FINGERPRINT = pageCursorFingerprint({
  filters: { status: "failed" },
  search: "",
  sort: { field: "startedAt", direction: "desc" },
});
const BINDING = { kind: "workflows.runs", fingerprint: FINGERPRINT };
const POSITION = ["2026-12-16T10:00:00.000Z", "run-2"] as const;

function codec(
  overrides: Parameters<typeof createCursorCodec>[0] = { keys: [{ version: "k1", secret: KEY }] },
) {
  return createCursorCodec(overrides);
}

function stubContext(query: Record<string, string | undefined>): Pick<Context, "req"> {
  return {
    req: {
      query: (name?: string) => (name === undefined ? query : query[name]),
    },
  } as unknown as Pick<Context, "req">;
}

function pageApp(options: Parameters<typeof parsePageRequest>[1]) {
  const app = new Hono();
  app.onError(
    (error, c) =>
      handleDomainError(error, c) ??
      c.json({ error: "internal test error", code: "INTERNAL_ERROR" }, 500),
  );
  app.get("/page", (c) => ok(c, parsePageRequest<CursorPosition>(c, options)));
  return app;
}

describe("page query parsing through the contract schema", () => {
  it("applies the endpoint default and reports the effective capped limit", () => {
    expect(parsePageQuery(stubContext({}), { defaultLimit: 25, maxLimit: 100 })).toEqual({
      limit: 25,
      maxLimit: 100,
      capped: false,
      cursor: null,
    });
    expect(
      parsePageQuery(stubContext({ limit: "500" }), { defaultLimit: 25, maxLimit: 100 }),
    ).toEqual({
      limit: 100,
      maxLimit: 100,
      capped: true,
      cursor: null,
    });
    expect(
      parsePageQuery(stubContext({ limit: "100" }), { defaultLimit: 25, maxLimit: 100 }),
    ).toEqual({
      limit: 100,
      maxLimit: 100,
      capped: false,
      cursor: null,
    });
  });

  it("keeps the legacy parseLimitOffset export for current callers", () => {
    expect(
      parseLimitOffset(stubContext({ limit: "100", offset: "5" }) as Context, { maxLimit: 50 }),
    ).toEqual({
      limit: 50,
      offset: 5,
    });
  });

  it.each(["0", "-1", "1.5", "abc", ""])(
    "returns 400 INVALID_PAGE_LIMIT for limit=%j",
    async (limit) => {
      const app = pageApp({
        defaultLimit: 20,
        maxLimit: 50,
        codec: codec(),
        ...BINDING,
      });
      const response = await app.request(`/page?limit=${encodeURIComponent(limit)}`);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string; code: string; details: unknown };
      expect(body.code).toBe("INVALID_PAGE_LIMIT");
      expect(body.error).toContain("Validation failed for limit");
      expect(body.details).toMatchObject({ field: "limit" });
    },
  );

  it("parses and caps to the shared hard maximum by default", async () => {
    const app = pageApp({ codec: codec(), ...BINDING });
    const response = await app.request("/page?limit=999");
    expect(response.status).toBe(200);
    expect((await response.json()) as unknown).toEqual({
      data: { limit: MAX_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT, capped: true, position: null },
    });
  });
});

describe("cursor codec", () => {
  it("round-trips a typed position tuple and produces an opaque token", () => {
    const c = codec();
    const token = c.encode({ ...BINDING, position: POSITION });
    expect(token.startsWith("pc1.k1.")).toBe(true);
    expect(token.length).toBeLessThanOrEqual(MAX_PAGE_CURSOR_LENGTH);
    expect(c.decode(token, BINDING)).toEqual(POSITION);

    const raw = Buffer.from(token.split(".")[2]!, "base64url").toString("utf8");
    expect(raw).not.toContain("run-2");
    expect(raw).not.toContain("startedAt");
    expect(token).not.toContain("run-2");
    expect(token).not.toContain(FINGERPRINT);
  });

  it("rejects a cursor from another collection or another normalized query", () => {
    const c = codec();
    const token = c.encode({ ...BINDING, position: POSITION });
    const wrongKind = (() => {
      try {
        c.decode(token, { kind: "forms.submissions", fingerprint: FINGERPRINT });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(wrongKind).toBeInstanceOf(InvalidCursorError);
    expect((wrongKind as InvalidCursorError).code).toBe("INVALID_CURSOR");
    expect((wrongKind as InvalidCursorError).httpStatus).toBe(400);
    expect((wrongKind as InvalidCursorError).reason).toBe("wrong_kind");

    const wrongQuery = (() => {
      try {
        c.decode(token, {
          kind: "workflows.runs",
          fingerprint: pageCursorFingerprint({
            filters: { status: "waiting" },
            search: "",
            sort: "x",
          }),
        });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(wrongQuery).toBeInstanceOf(InvalidCursorError);
    expect((wrongQuery as InvalidCursorError).reason).toBe("wrong_query");
  });

  it("rejects malformed, truncated, tampered and unknown-version cursors", () => {
    const c = codec();
    const token = c.encode({ ...BINDING, position: POSITION });
    const [prefix, keyVersion, body] = token.split(".");
    const changed = body!.split("");
    const middle = Math.min(10, changed.length - 1);
    changed[middle] = changed[middle] === "A" ? "B" : "A";
    const cases: Array<[string, string | undefined]> = [
      ["not-a-cursor", "malformed"],
      ["pc1.k1.", "malformed"],
      [`${prefix}.${keyVersion}.${body!.slice(0, -8)}`, undefined],
      [`${prefix}.${keyVersion}.${changed.join("")}`, "tampered"],
      [`pc2.${keyVersion}.${body}`, "unknown_version"],
      [`${prefix}.missing.${body}`, "unknown_version"],
    ];
    for (const [bad, expectedReason] of cases) {
      const error = (() => {
        try {
          c.decode(bad, BINDING);
          return null;
        } catch (caught) {
          return caught;
        }
      })();
      expect(error, bad).toBeInstanceOf(InvalidCursorError);
      expect((error as InvalidCursorError).code, bad).toBe("INVALID_CURSOR");
      if (expectedReason) {
        expect((error as InvalidCursorError).reason, bad).toBe(expectedReason);
      }
    }
  });

  it("supports key rotation with an old decrypt key and a new active encrypt key", () => {
    const oldCodec = createCursorCodec({ keys: [{ version: "1", secret: "11".repeat(32) }] });
    const oldToken = oldCodec.encode({ ...BINDING, position: POSITION });
    const rotating = createCursorCodec({
      keys: [
        { version: "1", secret: "11".repeat(32) },
        { version: "2", secret: "22".repeat(32) },
      ],
      activeKeyVersion: "2",
    });
    expect(rotating.decode(oldToken, BINDING)).toEqual(POSITION);
    const newToken = rotating.encode({ ...BINDING, position: POSITION });
    expect(newToken.startsWith("pc1.2.")).toBe(true);
    expect(rotating.decode(newToken, BINDING)).toEqual(POSITION);

    const onlyNew = createCursorCodec({ keys: [{ version: "2", secret: "22".repeat(32) }] });
    expect(() => onlyNew.decode(oldToken, BINDING)).toThrow(InvalidCursorError);
    expect(() => onlyNew.encode({ ...BINDING, position: POSITION })).not.toThrow();
  });

  it("requires explicit active-key selection when rotating and never invents a key", () => {
    expect(() => createCursorCodec({ keys: [] })).toThrow(/at least one key/);
    expect(() =>
      createCursorCodec({
        keys: [
          { version: "1", secret: KEY },
          { version: "2", secret: KEY },
        ],
      }),
    ).toThrow(/activeKeyVersion/);
    expect(() => codec({ keys: [{ version: "k1", secret: new Uint8Array(31) }] })).toThrow();
    const envCodec = cursorCodecFromEnv({
      [PAGE_CURSOR_KEYS_ENV]: JSON.stringify({ "1": "a".repeat(32) }),
    });
    const envToken = envCodec.encode({ ...BINDING, position: POSITION });
    expect(envCodec.decode(envToken, BINDING)).toEqual(POSITION);
    expect(() => cursorCodecFromEnv({})).toThrow(PAGE_CURSOR_KEYS_ENV);
    expect(() =>
      cursorCodecFromEnv({
        [PAGE_CURSOR_KEYS_ENV]: JSON.stringify({ "1": "11".repeat(32), "2": "22".repeat(32) }),
      }),
    ).toThrow(PAGE_CURSOR_ACTIVE_KEY_ENV);
  });

  it("reads both old and new keys from environment configuration", () => {
    const env = {
      [PAGE_CURSOR_KEYS_ENV]: JSON.stringify({ "1": "11".repeat(32), "2": "22".repeat(32) }),
      [PAGE_CURSOR_ACTIVE_KEY_ENV]: "2",
    };
    const c = cursorCodecFromEnv(env);
    const token = c.encode({ ...BINDING, position: POSITION });
    expect(token.startsWith("pc1.2.")).toBe(true);
    expect(c.decode(token, BINDING)).toEqual(POSITION);
  });
});

describe("canonical query fingerprint", () => {
  it("ignores object key order and undefined fields but binds filters/search/sort values", () => {
    const a = pageCursorFingerprint({
      filters: { status: "failed", orgId: "org-1" },
      search: "hello",
      sort: { field: "startedAt", direction: "desc" },
    });
    const b = pageCursorFingerprint({
      sort: { direction: "desc", field: "startedAt" },
      search: "hello",
      filters: { orgId: "org-1", status: "failed", ignored: undefined },
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(
      pageCursorFingerprint({
        filters: { status: "waiting", orgId: "org-1" },
        search: "hello",
        sort: { field: "startedAt", direction: "desc" },
      }),
    ).not.toBe(a);
    expect(
      pageCursorFingerprint({
        filters: { status: "failed", orgId: "org-1" },
        search: "hello",
        sort: { field: "startedAt", direction: "asc" },
      }),
    ).not.toBe(a);
  });
});

describe("pageFromRows", () => {
  const rows = [
    { id: "r1", at: "t3" },
    { id: "r2", at: "t2" },
    { id: "r3", at: "t1" },
  ];
  const options = { codec: codec(), ...BINDING };

  it("returns limit rows and builds nextCursor from the last returned row only", () => {
    const seen: string[] = [];
    const page = pageFromRows(
      rows,
      2,
      (row) => {
        seen.push(row.id);
        return [row.at, row.id];
      },
      options,
    );
    expect(page.items.map((row) => row.id)).toEqual(["r1", "r2"]);
    expect(seen).toEqual(["r2"]);
    expect(page.nextCursor).not.toBeNull();
    expect(options.codec.decode(page.nextCursor!, BINDING)).toEqual(["t2", "r2"]);
    expect(options.codec.decode(page.nextCursor!, BINDING)).not.toEqual(["t1", "r3"]);
  });

  it("returns a null nextCursor for final, short and empty pages without calling positionOf", () => {
    const positionOf = () => {
      throw new Error("positionOf must not be called when there is no extra row");
    };
    expect(pageFromRows(rows.slice(0, 2), 2, positionOf, options)).toEqual({
      items: rows.slice(0, 2),
      nextCursor: null,
    });
    expect(pageFromRows(rows.slice(0, 1), 2, positionOf, options)).toEqual({
      items: rows.slice(0, 1),
      nextCursor: null,
    });
    expect(pageFromRows([], 2, positionOf, options)).toEqual({ items: [], nextCursor: null });
  });

  it("refuses more than limit+1 rows and an invalid limit", () => {
    expect(() => pageFromRows(rows, 1, (row) => [row.at, row.id], options)).toThrow(RangeError);
    expect(() => pageFromRows([], 0, (row: (typeof rows)[number]) => [row.id], options)).toThrow(
      RangeError,
    );
    expect(() =>
      pageFromRows(rows, MAX_PAGE_LIMIT + 1, (row) => [row.at, row.id], options),
    ).toThrow(RangeError);
  });
});

describe("parsePageRequest over HTTP", () => {
  it("preserves the position when limit changes but rejects the cursor for another query", async () => {
    const c = codec();
    const token = c.encode({ ...BINDING, position: POSITION });
    const options = { defaultLimit: 20, maxLimit: 50, codec: c, ...BINDING };
    const response = await pageApp(options).request(
      `/page?limit=50&cursor=${encodeURIComponent(token)}`,
    );
    expect(response.status).toBe(200);
    expect((await response.json()) as unknown).toEqual({
      data: { limit: 50, maxLimit: 50, capped: false, position: POSITION },
    });

    const changedQuery = pageApp({
      ...options,
      fingerprint: pageCursorFingerprint({ filters: { status: "waiting" } }),
    });
    const rejected = await changedQuery.request(
      `/page?limit=10&cursor=${encodeURIComponent(token)}`,
    );
    expect(rejected.status).toBe(400);
    const body = (await rejected.json()) as {
      code: string;
      details: { field: string; reason: string };
    };
    expect(body.code).toBe("INVALID_CURSOR");
    expect(body.details).toMatchObject({ field: "cursor", reason: "wrong_query" });
  });

  it("returns 400 INVALID_CURSOR for a corrupt cursor and never falls back to page one", async () => {
    const app = pageApp({
      defaultLimit: 20,
      maxLimit: 50,
      codec: codec(),
      ...BINDING,
    });
    for (const cursor of ["not-a-cursor", "pc1.k1.AAAA", ""]) {
      const response = await app.request(`/page?cursor=${encodeURIComponent(cursor)}`);
      expect(response.status, cursor).toBe(400);
      const body = (await response.json()) as { code: string; details: { field: string } };
      expect(body.code).toBe("INVALID_CURSOR");
      expect(body.details.field).toBe("cursor");
    }
  });

  it("raises the shared typed error classes for invalid input", () => {
    expect(() => parsePageQuery(stubContext({ limit: "0" }))).toThrow(InvalidPageLimitError);
    expect(() =>
      parsePageQuery(stubContext({ cursor: "x".repeat(MAX_PAGE_CURSOR_LENGTH + 1) })),
    ).toThrow(InvalidCursorError);
  });
});

describe("fetchCursorPageWithPrevious", () => {
  const rows = ["a", "b", "c", "d", "e", "f"].map((id, index) => ({
    id,
    at: `2026-12-16T10:0${6 - index}:00.000Z`,
  }));
  const display = rows; // caller's display order (newest first)
  const positionOf = (row: (typeof rows)[number]) => [row.at, row.id] as const;
  const fetchRows = async ({
    direction,
    key,
    limit,
  }: {
    direction: "after" | "before";
    key: readonly (string | number | boolean | null)[] | null;
    limit: number;
  }) => {
    if (!key) return display.slice(0, limit);
    const index = display.findIndex((row) => row.at === key[0] && row.id === key[1]);
    const before = display.slice(0, Math.max(0, index));
    const after = display.slice(index + 1);
    return (direction === "after" ? after : before.slice().reverse()).slice(0, limit);
  };
  const build = (limit: number, position: CursorPosition | null) =>
    fetchCursorPageWithPrevious({
      limit,
      position: position === null ? null : (position as never),
      fetchRows,
      positionOf,
      codec: codec(),
      ...BINDING,
    });

  it("walks forward and backward with real positions and no client history", async () => {
    const first = await build(2, null);
    expect(first.items.map((row) => row.id)).toEqual(["a", "b"]);
    expect(first.previousCursor).toBeNull();
    expect(first.nextCursor).not.toBeNull();

    const second = await build(2, codec().decode(first.nextCursor!, BINDING));
    // decode returns the wire position; splitDirectedCursorPosition is what domain routes call.
    expect(second.items.map((row) => row.id)).toEqual(["c", "d"]);
    expect(second.previousCursor).not.toBeNull();
    expect(second.nextCursor).not.toBeNull();

    const back = await build(2, codec().decode(second.previousCursor!, BINDING));
    expect(back.items.map((row) => row.id)).toEqual(["a", "b"]);
    expect(back.previousCursor).toBeNull();
    expect(codec().decode(back.nextCursor!, BINDING)).toEqual(
      codec().decode(first.nextCursor!, BINDING),
    );

    const third = await build(2, codec().decode(second.nextCursor!, BINDING));
    expect(third.items.map((row) => row.id)).toEqual(["e", "f"]);
    expect(third.nextCursor).toBeNull();
    const thirdBack = await build(2, codec().decode(third.previousCursor!, BINDING));
    expect(thirdBack.items.map((row) => row.id)).toEqual(["c", "d"]);
  });

  it("splits a directed position and rejects a position without a direction or keys", () => {
    expect(splitDirectedCursorPosition(["before", "at", "id"])).toEqual({
      direction: "before",
      key: ["at", "id"],
    });
    expect(() => splitDirectedCursorPosition(["sideways", "at", "id"])).toThrow(InvalidCursorError);
    expect(() => splitDirectedCursorPosition(["before"])).toThrow(InvalidCursorError);
  });
});

// Compile-time assertion: the builder returns the shared contract page shape.
const _pageShape: CursorPage<{ id: string }> = { items: [], nextCursor: null };
void _pageShape;
