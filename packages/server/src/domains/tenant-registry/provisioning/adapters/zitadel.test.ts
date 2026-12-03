import { describe, expect, it } from "vitest";
import { isAlreadyExists } from "./zitadel";

/**
 * SRV-ID-08: provisioning classified a retry by matching the error's **prose** — `/already exists|409|Conflict/i` — so a wording change in ZITADEL, or a tenant name
 * containing "conflict", reclassified a real failure as success. The status and ZITADEL's gRPC code are carried as data now, and this predicate reads only those.
 */
const errorWith = (details: unknown) => Object.assign(new Error("boom"), { details });

describe("isAlreadyExists", () => {
  it("treats HTTP 409 as already-exists", () => {
    expect(isAlreadyExists(errorWith({ status: 409 }))).toBe(true);
  });

  it("treats ZITADEL's gRPC code 6 as already-exists, whatever the HTTP status", () => {
    // Some management endpoints report Already Exists as a 400 with code 6 in the body.
    expect(isAlreadyExists(errorWith({ status: 400, code: 6 }))).toBe(true);
  });

  it("does not classify by prose any more", () => {
    // The old behaviour would have said true here. A tenant named "Conflict Ltd" must not make a failure look like success.
    const cause = Object.assign(new Error("org Conflict Ltd already exists"), {
      details: { status: 500 },
    });
    expect(isAlreadyExists(cause)).toBe(false);
  });

  it("is false for anything that is not a classified adaptor error", () => {
    expect(isAlreadyExists(new Error("already exists"))).toBe(false);
    expect(isAlreadyExists(null)).toBe(false);
    expect(isAlreadyExists({ details: {} })).toBe(false);
  });
});
