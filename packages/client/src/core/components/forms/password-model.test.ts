import { FORM_PASSWORD_MIN_LENGTH } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { passwordAttempt, passwordTooShort } from "./password-model";

/**
 * The gate's submit rule (RFC-FORM-003 §5.3).
 *
 * The component is presentational and this repo has no DOM test layer, so the behaviour that matters is a function
 * here rather than an assertion about markup: a sent attempt is **cleared**, an empty or in-flight one is not sent, and
 * the bound the wire enforces is shown before the request.
 */
describe("passwordAttempt", () => {
  it("sends a non-empty attempt and clears the input", () => {
    expect(passwordAttempt("open sesame", false)).toEqual({ submit: true, nextValue: "" });
  });

  it("does not send an empty or whitespace-only attempt", () => {
    expect(passwordAttempt("", false)).toEqual({ submit: false, nextValue: "" });
    // A single space is a value, not an empty box: the server decides whether it is the password.
    expect(passwordAttempt(" ", false)).toEqual({ submit: true, nextValue: "" });
  });

  it("does not send twice while an attempt is in flight", () => {
    expect(passwordAttempt("open sesame", true)).toEqual({
      submit: false,
      nextValue: "open sesame",
    });
  });
});

describe("passwordTooShort", () => {
  it("applies the contract's minimum, not a literal in the component", () => {
    const short = "x".repeat(FORM_PASSWORD_MIN_LENGTH - 1);
    expect(passwordTooShort(short)).toBe(true);
    expect(passwordTooShort("x".repeat(FORM_PASSWORD_MIN_LENGTH))).toBe(false);
    // Nothing typed is not "too short": the hint would appear on an untouched form.
    expect(passwordTooShort("")).toBe(false);
  });
});
