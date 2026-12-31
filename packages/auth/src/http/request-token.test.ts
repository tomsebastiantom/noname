import { describe, expect, it } from "vitest";
import { accessTokenFromRequest } from "./request-token";

function request(
  headers: Record<string, string>,
  url?: string,
): { headers: Headers; url?: string } {
  return { headers: new Headers(headers), url };
}

describe("accessTokenFromRequest", () => {
  it("reads a Bearer token from the Authorization header", () => {
    expect(accessTokenFromRequest(request({ Authorization: "Bearer tok-123" }))).toBe("tok-123");
  });

  it("ignores raw access_token query parameters and cookies", () => {
    expect(
      accessTokenFromRequest(
        request(
          { Cookie: "access_token=cookie-tok; other=1" },
          "http://app.test/api/x?access_token=query-tok",
        ),
      ),
    ).toBeNull();
    expect(
      accessTokenFromRequest(
        request({}, "http://app.test/api/notifications/stream?access_token=query-tok"),
      ),
    ).toBeNull();
  });

  it("returns null when absent or not a Bearer credential", () => {
    expect(accessTokenFromRequest(request({}))).toBeNull();
    expect(accessTokenFromRequest(request({ Authorization: "Basic abc" }))).toBeNull();
  });
});
