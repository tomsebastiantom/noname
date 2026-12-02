import { describe, expect, it } from "vitest";
import { ValidationError } from "../kernel/errors/domain-error";
import { handleDomainError } from "./error-handler";

/**
 * `SRV-C-05` follow-up: a body that does not parse is a 400, not a 500.
 *
 * `c.req.json()` raises `JSON.parse`'s SyntaxError before route validation runs, and fifty-nine routes let it reach the generic handler, which
 * answered `500 {"error":"Internal server error"}` with no code. Three routes caught it by hand; this makes the handler do it once.
 */
function fakeContext() {
  const calls: { body: unknown; status: number }[] = [];
  const c = {
    json: (body: unknown, status: number) => {
      calls.push({ body, status });
      return { body, status } as unknown as Response;
    },
  };
  return { c: c as never, calls };
}

describe("handleDomainError", () => {
  it("answers a malformed JSON body with 400 and a code", () => {
    const { c, calls } = fakeContext();

    const response = handleDomainError(
      new SyntaxError('Expected property name or "} in JSON at position 1'),
      c,
    );

    expect(response).not.toBeNull();
    expect(calls[0]?.status).toBe(400);
    expect(calls[0]?.body).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("still treats an unrelated SyntaxError as unhandled", () => {
    const { c } = fakeContext();

    expect(
      handleDomainError(new SyntaxError("Unexpected token in generated expression"), c),
    ).toBeNull();
  });

  it("keeps mapping a DomainError to its own status", () => {
    const { c, calls } = fakeContext();

    handleDomainError(new ValidationError("email", "invalid"), c);

    expect(calls[0]?.status).toBe(400);
  });
});
