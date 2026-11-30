import { describe, expect, it } from "vitest";
import { createIdentity } from "./identity";

describe("createIdentity", () => {
  it("starts from the session id and replaces it in one place", () => {
    const identity = createIdentity("session-1");

    expect(identity.getSessionId()).toBe("session-1");
    expect(identity.identify("account-42")).toBe("session-1");
    expect(identity.getSessionId()).toBe("account-42");
  });

  it("reports only the first user attachment", () => {
    const identity = createIdentity("session-1");

    expect(identity.setUser({ id: "u1" })).toBe(true);
    expect(identity.setUser({ id: "u1" })).toBe(false);
    expect(identity.getUser()).toEqual({ id: "u1" });
  });

  it("forgets the account on clear so the next attach counts as first again", () => {
    const identity = createIdentity("session-1");
    identity.setUser({ id: "u1" });

    identity.clearUser();

    expect(identity.getUser()).toBeNull();
    expect(identity.setUser({ id: "u2" })).toBe(true);
  });
});
