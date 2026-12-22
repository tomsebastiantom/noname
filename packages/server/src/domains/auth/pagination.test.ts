import { describe, expect, it } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import {
  assertCollectionCursorPosition,
  assertDocumentMemberCursorPosition,
  assertScopeBindingCursorPosition,
  assertTeamCursorPosition,
  assertTeamMemberCursorPosition,
  assertTeamUserCursorPosition,
  assertUserAccessCursorPosition,
  compareCursorPositions,
  pageSortedRows,
} from "./pagination";

const codec = createCursorCodec({ keys: [{ version: "test", secret: "41".repeat(32) }] });

describe("auth keyset page helper", () => {
  it("orders tied primary keys by the unique tie-breaker and walks every row once", () => {
    const rows = [
      { slug: "b", id: "2" },
      { slug: "a", id: "b" },
      { slug: "a", id: "a" },
      { slug: "c", id: "1" },
    ];
    const positionOf = (row: (typeof rows)[number]) => [row.slug, row.id];
    const seen: string[] = [];
    let position: readonly string[] | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = pageSortedRows(rows, { limit: 1, position }, positionOf, {
        codec,
        kind: "test.rows",
        fingerprint: "a".repeat(64),
      });
      seen.push(...page.items.map((row) => `${row.slug}:${row.id}`));
      if (!page.nextCursor) break;
      position = codec.decode<readonly string[]>(page.nextCursor, {
        kind: "test.rows",
        fingerprint: "a".repeat(64),
      });
    }
    expect(seen).toEqual(["a:a", "a:b", "b:2", "c:1"]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("applies the exclusive position after the last returned row, independent of limit", () => {
    const rows = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }];
    const options = { codec, kind: "test.rows", fingerprint: "b".repeat(64) };
    const first = pageSortedRows(rows, { limit: 1, position: null }, (row) => [row.id], options);
    expect(first.items).toEqual([{ id: "1" }]);
    expect(first.nextCursor).not.toBeNull();
    const position = codec.decode<readonly string[]>(first.nextCursor!, {
      kind: options.kind,
      fingerprint: options.fingerprint,
    });
    const second = pageSortedRows(rows, { limit: 3, position }, (row) => [row.id], options);
    expect(second.items).toEqual([{ id: "2" }, { id: "3" }, { id: "4" }]);
    expect(second.nextCursor).toBeNull();
  });

  it("compares tuples by code-point order, shorter prefix first", () => {
    expect(compareCursorPositions(["a", "b"], ["a", "c"])).toBeLessThan(0);
    expect(compareCursorPositions(["a"], ["a", "b"])).toBeLessThan(0);
    expect(compareCursorPositions(["Z"], ["a"])).toBeLessThan(0);
    expect(compareCursorPositions(["a"], ["a"])).toBe(0);
  });

  it("rejects malformed position tuples at the cursor boundary", () => {
    expect(() => assertTeamUserCursorPosition([])).toThrow(InvalidCursorError);
    expect(() => assertTeamCursorPosition(["", "x"])).toThrow(InvalidCursorError);
    expect(() => assertTeamMemberCursorPosition([1 as never])).toThrow(InvalidCursorError);
    expect(() => assertCollectionCursorPosition(["id"])).toThrow(InvalidCursorError);
    expect(() => assertScopeBindingCursorPosition(["c", "t", "extra"])).toThrow(InvalidCursorError);
    expect(() => assertDocumentMemberCursorPosition(["x".repeat(1025)])).toThrow(
      InvalidCursorError,
    );
    expect(() => assertUserAccessCursorPosition(["team", "x"])).toThrow(InvalidCursorError);
    expect(assertUserAccessCursorPosition(["0", "x"])).toEqual(["0", "x"]);
  });
});
