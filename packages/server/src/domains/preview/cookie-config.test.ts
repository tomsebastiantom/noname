import { describe, expect, it } from "vitest";
import { previewCookieName, previewCookieSecure } from "./token";

describe("preview cookie hardening", () => {
  it("uses the plain name in development", () => {
    expect(previewCookieName({ NODE_ENV: "development" })).toBe("nn_preview");
    expect(previewCookieSecure({ NODE_ENV: "development" }, "nn_preview")).toBe(false);
  });

  it("defaults to the __Host- form with Secure in production", () => {
    const env = { NODE_ENV: "production" };
    const name = previewCookieName(env);
    expect(name).toBe("__Host-nn_preview");
    expect(previewCookieSecure(env, name)).toBe(true);
  });

  it("never emits a __Host- cookie without Secure, whatever the override says", () => {
    const env = { PREVIEW_COOKIE_NAME: "__Host-nn_preview", PREVIEW_COOKIE_SECURE: "false" };
    expect(previewCookieSecure(env, previewCookieName(env))).toBe(true);
  });

  it("honours explicit overrides for non-__Host deployments", () => {
    const env = { PREVIEW_COOKIE_NAME: "custom_preview", PREVIEW_COOKIE_SECURE: "true" };
    expect(previewCookieName(env)).toBe("custom_preview");
    expect(previewCookieSecure(env, "custom_preview")).toBe(true);
  });
});
