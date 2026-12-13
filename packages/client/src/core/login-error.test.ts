import { describe, expect, it } from "vitest";
import { ApiAuthError, ApiFailureError } from "../lib/api";
import { loginErrorMessage } from "./login-error";
import { DEFAULT_LOGIN_FORM_MESSAGES } from "./login-form-labels";

const messages = { errors: DEFAULT_LOGIN_FORM_MESSAGES.errors };

describe("a failed sign-in renders store content, not provider wording", () => {
  it("uses the document's refusal sentence for a refused credential", () => {
    // The provider's own text ("Invalid email or password") says whether the account exists — never render it.
    const err = new ApiAuthError("Invalid email or password");

    expect(loginErrorMessage(err, messages)).toBe(DEFAULT_LOGIN_FORM_MESSAGES.errors.refused);
  });

  it("keeps a rate-limit reason, which is the only detail the person can act on", () => {
    const err = new ApiFailureError(
      "Too many sign-in attempts; try again later",
      "AUTH_RATE_LIMITED",
      429,
    );

    expect(loginErrorMessage(err, messages)).toBe("Too many sign-in attempts; try again later");
  });

  it("never renders an empty alert on a layout document seeded before `errors` existed", () => {
    // An older stored document: the other message keys exist, the `errors` block does not.
    const legacy = {};

    expect(loginErrorMessage(new ApiAuthError("provider detail"), legacy)).toBe("Unauthorized");
    expect(loginErrorMessage(new Error("boom"), legacy)).toBe("Something went wrong. Try again.");
  });

  it("falls back to the document's generic sentence for a failure the form does not model", () => {
    expect(loginErrorMessage(new Error("boom"), messages)).toBe(
      DEFAULT_LOGIN_FORM_MESSAGES.errors.generic,
    );
  });
});
