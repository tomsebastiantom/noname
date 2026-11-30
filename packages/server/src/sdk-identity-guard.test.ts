import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The browser SDK must not own identity in mutable module state. The identity object is its only owner; this
 * guard lives in the server package because the browser package has no Node types.
 */
describe("browser SDK identity ownership", () => {
  const index = readFileSync(new URL("../../browser-sdk/src/index.ts", import.meta.url), "utf8");

  it("has no mutable session-id field or module-level account variables", () => {
    expect(index).not.toMatch(/session\.id\s*=/);
    expect(index).not.toMatch(/let currentUser/);
    expect(index).not.toMatch(/userIdentified/);
  });

  it("routes the session id through the identity accessor", () => {
    expect(index).toMatch(/createIdentity\(/);
    expect(index).toMatch(/identity\.getSessionId\(\)/);
  });
});

describe("browser SDK teardown", () => {
  it("destroy undoes the fetch patch and clears the account", () => {
    const index = readFileSync(new URL("../../browser-sdk/src/index.ts", import.meta.url), "utf8");

    expect(index).toMatch(/destroy\(\) \{[\s\S]*?trace\.dispose\(\)/);
    expect(index).toMatch(/destroy\(\) \{[\s\S]*?identity\.clearUser\(\)/);
  });
});
