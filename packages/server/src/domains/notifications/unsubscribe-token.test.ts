import { describe, expect, it } from "vitest";
import { signUnsubscribeToken, verifyUnsubscribeToken } from "./unsubscribe-token";

describe("unsubscribe token", () => {
  it("round-trips org and contact", () => {
    const token = signUnsubscribeToken({ orgId: "org-1", contactId: "contact-1" });
    expect(verifyUnsubscribeToken(token)).toMatchObject({
      orgId: "org-1",
      contactId: "contact-1",
    });
  });

  it("rejects a tampered payload", () => {
    const token = signUnsubscribeToken({ orgId: "org-1", contactId: "contact-1" });
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ orgId: "org-2", contactId: "contact-1", exp: 9_999_999_999 }),
    ).toString("base64url");
    expect(verifyUnsubscribeToken(`${forged}.${signature}`)).toBeNull();
    expect(verifyUnsubscribeToken(`${payload}.${signature?.slice(0, -2)}xx`)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signUnsubscribeToken({
      orgId: "org-1",
      contactId: "contact-1",
      ttlSeconds: 60,
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(verifyUnsubscribeToken(token, new Date("2026-01-01T00:00:30Z"))).not.toBeNull();
    expect(verifyUnsubscribeToken(token, new Date("2026-01-01T00:02:00Z"))).toBeNull();
  });

  it("rejects malformed input without throwing", () => {
    expect(verifyUnsubscribeToken("")).toBeNull();
    expect(verifyUnsubscribeToken("not-a-token")).toBeNull();
    expect(verifyUnsubscribeToken("a.b.c.d")).toBeNull();
  });
});
