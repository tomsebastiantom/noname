import { describe, expect, it } from "vitest";
import { zitadelLoginError } from "./errors";

describe("zitadelLoginError", () => {
  it("never echoes the provider's message for a credential failure", () => {
    const error = zitadelLoginError(401, "Errors.User.NotFound (user 123)");

    expect(error.message).toBe("Invalid email or password");
    expect(error.httpStatus).toBe(401);
    expect(error.message).not.toContain("Errors.User");
  });

  it("uses the caller's fallback for non-credential flows", () => {
    const error = zitadelLoginError(
      400,
      "invalid_grant",
      "Sign-in with the identity provider failed",
    );

    expect(error.message).toBe("Sign-in with the identity provider failed");
    expect(error.httpStatus).toBe(401);
  });

  it("maps rate limiting to 429 without provider text", () => {
    const error = zitadelLoginError(429, "quota exceeded");

    expect(error.httpStatus).toBe(429);
    expect(error.message).toBe("Too many sign-in attempts; try again later");
  });

  it("maps provider outages to 503", () => {
    const error = zitadelLoginError(503, "upstream connect error");

    expect(error.httpStatus).toBe(503);
    expect(error.message).toBe("Sign-in is temporarily unavailable");
  });

  it("keeps bounded provider context only as non-rendered details for unknown statuses", () => {
    const error = zitadelLoginError(418, "teapot");

    expect(error.message).toBe("Sign-in failed");
    expect(error.details).toEqual({ providerStatus: 418, providerMessage: "teapot" });
  });
});
