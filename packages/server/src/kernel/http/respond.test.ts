import { apiDeletedSchema, apiErrorSchema, apiSuccessSchema } from "@noname/contracts";
import type { Context } from "hono";
import { describe, expect, it } from "vitest";
import { created, deleted, error, notFound, ok } from "./respond";

/** Minimal `c.json` stub: the helpers only need the serializer's output. */
function context(): Context {
  return {
    json: (body: unknown, status?: number) => ({ body, status }),
  } as unknown as Context;
}

function bodyOf(result: unknown): unknown {
  return (result as { body: unknown }).body;
}

describe("response helpers emit the contract's envelope", () => {
  it("wraps success in { data }", () => {
    const result = ok(context(), { id: "1" });

    expect(apiSuccessSchema.safeParse(bodyOf(result)).success).toBe(true);
    expect(apiSuccessSchema.parse(bodyOf(result)).data).toEqual({ id: "1" });
  });

  it("wraps creation in { data } with 201", () => {
    const result = created(context(), { id: "2" });

    expect(apiSuccessSchema.safeParse(bodyOf(result)).success).toBe(true);
    expect((result as { status: number }).status).toBe(201);
  });

  it("wraps failures in { error, code } and keeps the status", () => {
    // A route that names a code keeps it.
    const failure = error(context(), "boom", 503, "unavailable");
    expect(apiErrorSchema.parse(bodyOf(failure))).toEqual({
      error: "boom",
      code: "unavailable",
    });
    expect((failure as { status: number }).status).toBe(503);

    // A route that does not still gets a stable discriminator, so a client never matches on the message.
    expect(apiErrorSchema.parse(bodyOf(notFound(context())))).toEqual({
      error: "not found",
      code: "NOT_FOUND",
    });
    expect(apiErrorSchema.parse(bodyOf(error(context(), "boom", 503))).code).toBe(
      "SERVICE_UNAVAILABLE",
    );
    expect(apiErrorSchema.parse(bodyOf(error(context(), "boom"))).code).toBe("INTERNAL_ERROR");
  });

  it("emits the delete envelope, not a bare flag", () => {
    expect(apiDeletedSchema.safeParse(bodyOf(deleted(context()))).success).toBe(true);
  });
});
