import { describe, expect, it } from "vitest";
import { accessTokenFromRequest } from "./request-token";

/**
 * AUTH-07: the extractor accepted a header, a query parameter and a cookie unconditionally, so a surface that should only
 * read a header also accepted `?access_token=` (logged by every proxy) and a cookie. The policy is the caller's.
 */
function request(
  headers: Record<string, string>,
  url?: string,
): { headers: Headers; url?: string } {
  return { headers: new Headers(headers), url };
}

const ALL = { sources: ["header", "query", "cookie"] } as const;

describe("accessTokenFromRequest", () => {
  it("reads Bearer token", () => {
    expect(accessTokenFromRequest(request({ Authorization: "Bearer tok-123" }), ALL)).toBe(
      "tok-123",
    );
  });

  it("reads access_token cookie when the policy allows it", () => {
    expect(
      accessTokenFromRequest(request({ Cookie: "access_token=cookie-tok; other=1" }), ALL),
    ).toBe("cookie-tok");
  });

  it("refuses a transport the surface did not allow", () => {
    // The header-only surface: a query token is ignored even though it is present.
    expect(
      accessTokenFromRequest(request({}, "http://app.test/api/x?access_token=query-tok"), {
        sources: ["header"],
      }),
    ).toBeNull();
    // The stream surface that must accept the query still does.
    expect(
      accessTokenFromRequest(
        request({}, "http://app.test/api/notifications/stream?access_token=query-tok"),
        { sources: ["query"] },
      ),
    ).toBe("query-tok");
  });

  it("follows the caller's precedence", () => {
    const both = request({ Authorization: "Bearer header-tok", Cookie: "access_token=cookie-tok" });
    expect(accessTokenFromRequest(both, { sources: ["header", "cookie"] })).toBe("header-tok");
    expect(accessTokenFromRequest(both, { sources: ["cookie", "header"] })).toBe("cookie-tok");
  });

  it("does not trust a cookie it cannot decode", () => {
    // A malformed percent-encoding used to be returned raw, so a broken header became a credential.
    expect(
      accessTokenFromRequest(request({ Cookie: "access_token=%E0%A4%A" }), { sources: ["cookie"] }),
    ).toBeNull();
  });

  it("returns null when absent", () => {
    expect(accessTokenFromRequest(request({}), ALL)).toBeNull();
    expect(accessTokenFromRequest(request({ Authorization: "Basic abc" }), ALL)).toBeNull();
  });
});
