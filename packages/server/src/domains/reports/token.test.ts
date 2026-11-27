import { describe, expect, it } from "vitest";
import { signReportToken, verifyReportToken } from "./token";

describe("report download token", () => {
  it("round-trips the export identity", () => {
    const { token, expiresAt } = signReportToken({ orgId: "org-1", exportId: "exp-1" });
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(verifyReportToken(token)).toMatchObject({ orgId: "org-1", exportId: "exp-1" });
  });

  it("refuses a tampered payload or signature", () => {
    const { token } = signReportToken({ orgId: "org-1", exportId: "exp-1" });
    const [body, signature] = token.split(".");
    const forged = `${Buffer.from(
      JSON.stringify({ orgId: "org-2", exportId: "exp-1", exp: Date.now() + 60_000 }),
    ).toString("base64url")}.${signature}`;
    expect(verifyReportToken(forged)).toBeNull();
    expect(verifyReportToken(`${body}.deadbeef`)).toBeNull();
    expect(verifyReportToken("garbage")).toBeNull();
  });

  it("refuses an expired link", () => {
    const { token } = signReportToken({ orgId: "org-1", exportId: "exp-1" }, Date.now(), 1000);
    expect(verifyReportToken(token, Date.now() + 5000)).toBeNull();
  });
});
