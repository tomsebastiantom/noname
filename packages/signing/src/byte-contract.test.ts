import { describe, expect, it } from "vitest";
import { canonicalizeJson } from "./canonical";
import { DSSE_PAYLOAD_TYPE, dssePae } from "./dsse";

/**
 * SIG-01: the package owned the signature but not the bytes. Both halves of "what bytes are signed" now live here,
 * so two signers and a future verifier take their serialisation from one implementation.
 */
describe("canonical JSON", () => {
  it("is insensitive to key order and stable to array order", () => {
    const a = { a: { b: 3, y: 2 }, z: 1 };
    const b = { z: 1, a: { y: 2, b: 3 } };

    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"a":{"b":3,"y":2},"z":1}');
    expect(canonicalizeJson([1, 2, 3])).not.toBe(canonicalizeJson([3, 2, 1]));
  });

  it("normalizes -0 and rejects non-finite numbers", () => {
    expect(canonicalizeJson(-0)).toBe("0");
    expect(() => canonicalizeJson(Number.NaN)).toThrow(/non-finite/);
  });

  it("refuses values it cannot represent", () => {
    expect(() => canonicalizeJson(new Date())).toThrow(/plain objects/);
    expect(() => canonicalizeJson({ a: undefined })).toThrow(/unsupported/);
  });
});

describe("DSSE pre-authentication encoding", () => {
  it("prefixes type and byte lengths", () => {
    const encoded = new TextDecoder().decode(dssePae("text/plain", new TextEncoder().encode("hi")));
    expect(encoded).toBe(`DSSEv1 10 text/plain 2 hi`);
  });

  it("distinguishes a payload boundary shift from a type change", () => {
    // The length fields are why "x" + "ab" cannot be reinterpreted as "xa" + "b".
    const a = dssePae("x", new TextEncoder().encode("ab"));
    const b = dssePae("xa", new TextEncoder().encode("b"));
    expect(new TextDecoder().decode(a)).not.toBe(new TextDecoder().decode(b));
  });

  it("names the in-toto payload type", () => {
    expect(DSSE_PAYLOAD_TYPE).toBe("application/vnd.in-toto+json");
  });
});
