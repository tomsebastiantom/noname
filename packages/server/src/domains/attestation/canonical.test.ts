import { describe, expect, it } from "vitest";
import { canonicalizeJson, digestOf, RELEASE_MANIFEST_DOMAIN, sha256Hex } from "./canonical";

describe("canonicalizeJson", () => {
  it("is independent of key insertion order", () => {
    const a = { z: 1, a: { y: 2, b: 3 } };
    const b = { a: { b: 3, y: 2 }, z: 1 };
    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"a":{"b":3,"y":2},"z":1}');
  });

  it("preserves array order (arrays are ordered data, not sets)", () => {
    expect(canonicalizeJson([3, 1, 2])).toBe("[3,1,2]");
    expect(canonicalizeJson([1, 2, 3])).not.toBe(canonicalizeJson([3, 2, 1]));
  });

  it("emits no insignificant whitespace", () => {
    expect(canonicalizeJson({ a: [1, { b: null }] })).toBe('{"a":[1,{"b":null}]}');
  });

  it("keeps non-ASCII characters literal rather than \\u-escaped", () => {
    expect(canonicalizeJson({ s: "café — ünïcode" })).toBe('{"s":"café — ünïcode"}');
  });

  it("escapes control characters and quotes", () => {
    expect(canonicalizeJson({ s: 'a"b\nc' })).toBe('{"s":"a\\"b\\nc"}');
  });

  it("formats numbers by ECMAScript number-to-string", () => {
    expect(canonicalizeJson(1)).toBe("1");
    expect(canonicalizeJson(1.0)).toBe("1");
    expect(canonicalizeJson(-0)).toBe("0");
    expect(canonicalizeJson(1e21)).toBe("1e+21");
    expect(canonicalizeJson(0.5)).toBe("0.5");
  });

  it("accepts a null-prototype object", () => {
    const bare = Object.assign(Object.create(null), { b: 1, a: 2 });
    expect(canonicalizeJson(bare)).toBe('{"a":2,"b":1}');
  });

  describe("rejects values whose mangling would be silent", () => {
    it("non-finite numbers (JSON.stringify would emit null)", () => {
      expect(() => canonicalizeJson(Number.NaN)).toThrow(/non-finite/);
      expect(() => canonicalizeJson(Number.POSITIVE_INFINITY)).toThrow(/non-finite/);
    });

    it("undefined, functions, symbols and BigInt", () => {
      expect(() => canonicalizeJson({ a: undefined })).toThrow(/unsupported value type/);
      expect(() => canonicalizeJson({ a: () => 1 })).toThrow(/unsupported value type/);
      expect(() => canonicalizeJson({ a: Symbol("x") })).toThrow(/unsupported value type/);
      expect(() => canonicalizeJson({ a: 1n })).toThrow(/unsupported value type/);
    });

    it("non-plain objects such as Date and Map", () => {
      expect(() => canonicalizeJson({ at: new Date(0) })).toThrow(/plain objects/);
      expect(() => canonicalizeJson(new Map())).toThrow(/plain objects/);
    });

    it("circular structures", () => {
      const node: Record<string, unknown> = {};
      node.self = node;
      expect(() => canonicalizeJson(node)).toThrow(/circular/);
    });

    it("circular arrays", () => {
      const list: unknown[] = [];
      list.push(list);
      expect(() => canonicalizeJson(list)).toThrow(/circular/);
    });
  });
});

describe("digestOf", () => {
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: "client_bundle", digest: { sha256: "9f2c" } }],
    predicate: { sequence: 41, previous: { digest: "3b77" } },
  };

  it("is stable across key order", () => {
    const reordered = {
      predicate: { previous: { digest: "3b77" }, sequence: 41 },
      subject: [{ digest: { sha256: "9f2c" }, name: "client_bundle" }],
      _type: "https://in-toto.io/Statement/v1",
    };
    expect(digestOf(statement)).toBe(digestOf(reordered));
  });

  it("produces lowercase hex sha256", () => {
    expect(digestOf(statement)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when any covered value changes", () => {
    const tampered = { ...statement, predicate: { sequence: 42, previous: { digest: "3b77" } } };
    expect(digestOf(statement)).not.toBe(digestOf(tampered));
  });

  it("is domain-separated from a raw hash of the same bytes", () => {
    expect(digestOf(statement)).not.toBe(sha256Hex(canonicalizeJson(statement)));
  });

  it("uses the documented release-manifest domain by default", () => {
    const expected = sha256Hex(RELEASE_MANIFEST_DOMAIN + canonicalizeJson(statement));
    expect(digestOf(statement)).toBe(expected);
  });

  it("lets the caller select another domain for other attestation types", () => {
    expect(digestOf(statement, "noname/approval/v1\n")).not.toBe(digestOf(statement));
  });
});
