import { describe, expect, it } from "vitest";
import { edgeAssertionConfigured, mintEdgeAssertion } from "./assertion";
import type { Env } from "./types";

const complete = {
  EDGE_ASSERTION_PRIVATE_KEY: "x",
  EDGE_ASSERTION_PUBLIC_KEY: "y",
  EDGE_ASSERTION_KID: "kid",
  EDGE_ASSERTION_ISSUER: "edge",
  EDGE_ASSERTION_AUDIENCE: "origin",
} as unknown as Env;

/**
 * WRK-04: all five or none. A partial configuration used to be indistinguishable from an unconfigured one, so the
 * edge silently kept minting the weaker HMAC identity.
 */
describe("edge assertion configuration", () => {
  it("is off when nothing is configured", () => {
    expect(edgeAssertionConfigured({} as Env)).toBe(false);
  });

  it("throws instead of silently downgrading on a partial configuration", async () => {
    const partial = { ...complete, EDGE_ASSERTION_ISSUER: "" } as unknown as Env;

    expect(() => edgeAssertionConfigured(partial)).toThrow(/partially configured.*issuer/);
    await expect(
      mintEdgeAssertion(partial, { orgId: "org-1", userId: "u1", roles: ["admin"] }),
    ).rejects.toThrow(/partially configured/);
  });

  it("is on when all five are configured", () => {
    expect(edgeAssertionConfigured(complete)).toBe(true);
  });
});
