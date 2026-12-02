import { describe, expect, it } from "vitest";
import { isAbortError, prefetchFailureMessage } from "./use-app-page-loader";

/**
 * AUTH-05 remainder: the live walk rendered `Error: signal is aborted without reason` as the login page.
 *
 * The budget firing is correct; showing the DOMException to a user is not. These pin the classification and the message, which is the part that
 * leaked, without needing a browser.
 */
describe("prefetch abort handling", () => {
  it("recognises an aborted fetch by name", () => {
    expect(isAbortError(new DOMException("signal is aborted without reason", "AbortError"))).toBe(
      true,
    );
  });

  it("recognises an abort by message when it is a plain Error", () => {
    expect(isAbortError(new Error("The operation was aborted"))).toBe(true);
  });

  it("does not swallow a real failure", () => {
    expect(isAbortError(new Error("HTTP 500"))).toBe(false);
    expect(prefetchFailureMessage(new Error("HTTP 500"))).toBeNull();
  });

  it("replaces the abort message with something actionable", () => {
    const message = prefetchFailureMessage(
      new DOMException("signal is aborted without reason", "AbortError"),
    );

    expect(message).toBe("This page took too long to load. Reload to try again.");
    expect(message).not.toMatch(/aborted/i);
  });
});
