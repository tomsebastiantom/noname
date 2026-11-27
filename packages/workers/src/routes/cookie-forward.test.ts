import { describe, expect, it } from "vitest";
import { forwardedCookieHeader } from "./cookie-forward";

describe("forwardedCookieHeader", () => {
  it("forwards only the preview session cookie", () => {
    expect(forwardedCookieHeader("access_token=secret; nn_preview=abc.def; theme=dark")).toBe(
      "nn_preview=abc.def",
    );
  });

  it("also forwards the production __Host- form", () => {
    expect(forwardedCookieHeader("access_token=secret; __Host-nn_preview=abc.def")).toBe(
      "__Host-nn_preview=abc.def",
    );
  });

  it("drops everything when no allowlisted cookie is present", () => {
    expect(forwardedCookieHeader("access_token=secret; theme=dark")).toBeNull();
    expect(forwardedCookieHeader(undefined)).toBeNull();
    expect(forwardedCookieHeader("   ")).toBeNull();
  });

  it("does not match a lookalike name", () => {
    expect(forwardedCookieHeader("xnn_preview=evil; nn_preview_extra=evil")).toBeNull();
  });

  it("keeps a value containing an equals sign", () => {
    expect(forwardedCookieHeader("nn_preview=a=b.C")).toBe("nn_preview=a=b.C");
  });

  it("survives malformed segments", () => {
    expect(forwardedCookieHeader("; ; nn_preview=ok; broken")).toBe("nn_preview=ok");
  });
});
