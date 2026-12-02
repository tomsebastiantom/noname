import type { z } from "zod";
import { ContractError } from "../../platform/domain-error";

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
export function parseContract<T>(schema: z.ZodType<T>, data: unknown, label: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ContractError(`${label} response`, [
      ...parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
      ),
    ]);
  }
  return parsed.data;
}

/**
 * The route boundary: serialize, then validate what will actually be sent.
 *
 * Routes hand back domain objects (`Date`s, class instances), so the payload has to be checked after the serializer has run.
 */
export function parseWire<T>(schema: z.ZodType<T>, data: unknown, label: string): T {
  return parseContract(schema, JSON.parse(JSON.stringify(data)) as unknown, label);
}
