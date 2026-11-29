import { describe, expect, it } from "vitest";
import { proxyEndpointPath, proxyHeaders } from "./proxy-guard";

describe("proxyEndpointPath", () => {
  it("accepts a relative provider path", () => {
    expect(proxyEndpointPath("/v1/refunds")).toBe("/v1/refunds");
    expect(proxyEndpointPath("v1/refunds")).toBe("/v1/refunds");
  });

  it("rejects an absolute URL", () => {
    expect(() => proxyEndpointPath("https://evil.test/steal")).toThrowError(/relative path/);
    expect(() => proxyEndpointPath("file:///etc/passwd")).toThrowError(/relative path/);
  });

  it("rejects a protocol-relative host", () => {
    expect(() => proxyEndpointPath("//evil.test/steal")).toThrowError(/must not start with \/\//);
  });

  it("rejects traversal", () => {
    expect(() => proxyEndpointPath("/v1/../../admin")).toThrowError(/\.\./);
  });

  it("rejects an empty endpoint", () => {
    expect(() => proxyEndpointPath("  ")).toThrowError(/required/);
  });
});

describe("proxyHeaders", () => {
  it("drops headers that retarget or corrupt the transport", () => {
    const headers = proxyHeaders({
      Host: "evil.test",
      Authorization: "Bearer attacker",
      Cookie: "session=1",
      "Content-Length": "9999",
      "X-Request-Id": "keep-me",
    });

    expect(headers).toEqual({ "X-Request-Id": "keep-me" });
  });

  it("returns an empty object when none were given", () => {
    expect(proxyHeaders(undefined)).toEqual({});
  });
});
