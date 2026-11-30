import { describe, expect, it } from "vitest";
import * as auth from "../index";

/**
 * AUTH-06: `resolveAuthContextFromAccessToken` decoded the token itself and resolved roles from it, with zero
 * production callers. An exported helper that trusts an unverified payload is a footgun, so it is gone.
 */
describe("auth context surface", () => {
  it("does not export a resolver that decodes the token itself", () => {
    expect("resolveAuthContextFromAccessToken" in auth).toBe(false);
  });

  it("keeps the verified-payload resolver callers actually use", () => {
    expect(typeof auth.resolveAuthContextFromVerifiedPayload).toBe("function");
  });
});
