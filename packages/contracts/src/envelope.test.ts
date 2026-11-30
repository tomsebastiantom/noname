import { describe, expect, it } from "vitest";
import { apiDeletedSchema, apiErrorSchema, apiSuccessSchema, parseApiData } from "./envelope";

describe("the transport envelope", () => {
  it("accepts a success body and rejects a bare payload", () => {
    expect(apiSuccessSchema.safeParse({ data: [1, 2, 3] }).success).toBe(true);
    // A route returning a bare array used to fail only at the client's call site.
    expect(apiSuccessSchema.safeParse([1, 2, 3]).success).toBe(false);
    expect(apiSuccessSchema.safeParse({ items: [] }).success).toBe(false);
  });

  it("accepts an error with an optional code", () => {
    expect(apiErrorSchema.safeParse({ error: "not found" }).success).toBe(true);
    expect(apiErrorSchema.safeParse({ error: "conflict", code: "conflict" }).success).toBe(true);
    expect(apiErrorSchema.safeParse({ message: "legacy" }).success).toBe(false);
    expect(apiErrorSchema.safeParse({}).success).toBe(false);
  });

  it("keeps the delete envelope distinct", () => {
    expect(apiDeletedSchema.safeParse({ deleted: true }).success).toBe(true);
    expect(apiDeletedSchema.safeParse({ data: null }).success).toBe(false);
  });

  it("names the envelope when a body is not one", () => {
    expect(() => parseApiData(apiSuccessSchema, [1, 2, 3])).toThrow(/not a \{ data \} envelope/);
  });

  it("parses the route payload inside the envelope", () => {
    const schema = { parse: (value: unknown) => value as number[] };

    expect(parseApiData(schema, { data: [1, 2, 3] })).toEqual([1, 2, 3]);
  });
});
