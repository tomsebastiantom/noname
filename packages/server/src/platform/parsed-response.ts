import type { z } from "zod";
import { ContractError } from "./domain-error";

/**
 * Validates a response payload against its route descriptor, **after serialization** (CON-03).
 *
 * Routes hand back domain objects (`Date`s, class instances); the contract describes the wire shape. Parsing before
 * serialization validates something that will never be sent — the first version of the flags list route did exactly that and
 * would have answered 500 on every request.
 *
 * A violation is a server bug, so it becomes a coded `ContractError`: the error envelope requires a `code`, and a raw `ZodError`
 * would produce a body that violates `apiErrorSchema`.
 *
 * The `parse*` prefix is load-bearing twice over: it says what the function does, and the route-contract census recognizes a
 * `parse*(…)` payload as validation, so a route keeps its place in the ratchet when it shares the error mapping.
 */
export function parseWire<T>(schema: z.ZodType<T>, data: unknown, label: string): T {
  const wire = JSON.parse(JSON.stringify(data)) as unknown;
  const parsed = schema.safeParse(wire);
  if (!parsed.success) {
    throw new ContractError(`${label} response`, [
      ...parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
      ),
    ]);
  }
  return parsed.data;
}
