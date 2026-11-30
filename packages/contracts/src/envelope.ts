import { z } from "zod";

/**
 * The transport envelope: the one shape **every** route returns and every client unwraps.
 *
 * It was a convention implemented twice — `ok()`/`error()` on the server and `unwrapData`/`ApiErrorBody` on the
 * client — agreeing only by habit. A route returning a bare array or a differently named key failed at the call
 * site with a message that named neither the route nor the field.
 */
export const apiSuccessSchema = z.object({ data: z.unknown() });

export const apiErrorSchema = z.object({
  error: z.string(),
  /**
   * Machine-readable discriminator. Required: an optional code meant most failures had none, so clients matched the
   * human message — and a message is not a contract (CON-04).
   */
  code: z.string(),
});

/** `DELETE` responses carry this instead of `{ data }`. */
export const apiDeletedSchema = z.object({ deleted: z.literal(true) });

export type ApiError = z.infer<typeof apiErrorSchema>;

/**
 * Parse a response body as a success envelope and then as the route's own schema.
 *
 * The step order matters for the error message: "not an envelope" and "envelope with the wrong data" are
 * different failures, and a caller should not have to guess which one it hit.
 */
export function parseApiData<T>(schema: { parse(value: unknown): T }, body: unknown): T {
  const envelope = apiSuccessSchema.safeParse(body);
  if (!envelope.success) {
    throw new Error("Response is not a { data } envelope");
  }
  return schema.parse(envelope.data.data);
}
