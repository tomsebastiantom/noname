import { describe, expect, it } from "vitest";
import { ApiAuthError, ApiConflictError, ApiFailureError, isAuthError } from "./api";

/**
 * CON-04: the envelope was a convention, and the client matched on the human message
 * (`msg.includes("Please sign in to edit")`) because most error bodies carried no code.
 */
describe("api errors carry a machine-readable code", () => {
  it("marks an auth failure by its code, not its wording", () => {
    const fromCode = new ApiFailureError("anything at all", "UNAUTHORIZED", 401);

    expect(isAuthError(fromCode)).toBe(true);
    // The old text-based rule would have said "no" for this one.
    expect(isAuthError(new ApiAuthError("Session expired."))).toBe(true);
    expect(
      isAuthError(new ApiFailureError("Please sign in to edit this page", "FORBIDDEN", 403)),
    ).toBe(false);
  });

  it("keeps the code on conflict and generic failures", () => {
    expect(new ApiConflictError("revision is stale")).toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    expect(new ApiFailureError("boom", "INTERNAL_ERROR", 500)).toMatchObject({
      code: "INTERNAL_ERROR",
      status: 500,
    });
  });
});
