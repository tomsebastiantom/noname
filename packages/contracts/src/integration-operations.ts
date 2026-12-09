import { z } from "zod";

/**
 * Canonical integration operations (SRV-CM-12, `a+`): what a caller may ask for, never *how* to ask it.
 *
 * A caller names an operation and passes a typed input; the provider's URL exists only inside a per-provider binding, so no path ever reaches the API surface. That is stronger than
 * a path allowlist, which still trusts caller-supplied parameters — `GET /v1/customers?limit=10000` passes any list containing `/v1/customers`.
 *
 * Rules this file carries (from PLAN-DECIDED-WORK §J):
 *   - operation ids are stable and namespaced (`checkout.create`), never provider-prefixed for canonical work;
 *   - every input is bounded here, in the same entry as the operation, so a bound cannot be forgotten by a binding;
 *   - provider-only operations belong under a provider prefix (`stripe:balance.read`) and must not enter this set.
 */

/** Money is always minor units plus an ISO currency: a float amount is the bug this shape prevents. */
const moneySchema = z.object({
  amountMinor: z.number().int().nonnegative(),
  currency: z.string().min(3).max(3),
});

/** Opening a hosted checkout session. */
export const checkoutCreateInputSchema = z.object({
  ...moneySchema.shape,
  aggregateInstanceId: z.string().min(1),
  orderRef: z.string().min(1),
  /** Where the provider sends the customer after paying. Relative paths are resolved by the caller, not here. */
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  idempotencyKey: z.string().min(1).optional(),
});

/** Reading back a session the provider created. */
export const checkoutReadInputSchema = z.object({
  sessionId: z.string().min(1),
});

/** Creating a refund; an omitted amount means "the whole charge", which is why it is not defaulted to zero. */
export const refundCreateInputSchema = z.object({
  paymentReference: z.string().min(1),
  amountMinor: z.number().int().positive().optional(),
  orderRef: z.string().min(1),
  reason: z.string().max(500).optional(),
  idempotencyKey: z.string().min(1).optional(),
});

/**
 * The canonical set. A binding must reference one of these ids and nothing else — a test fails on an unknown id, so the vocabulary cannot drift away from its users.
 */
export const commerceOperations = {
  "checkout.create": {
    input: checkoutCreateInputSchema,
    summary: "Open a hosted checkout session for an order",
  },
  "checkout.read": {
    input: checkoutReadInputSchema,
    summary: "Read a checkout session the provider created",
  },
  "refund.create": {
    input: refundCreateInputSchema,
    summary: "Refund a payment, in full or in part",
  },
} as const;

export type CommerceOperationId = keyof typeof commerceOperations;
export type OperationInput<K extends CommerceOperationId> = z.infer<
  (typeof commerceOperations)[K]["input"]
>;

export const COMMERCE_OPERATION_IDS = Object.keys(commerceOperations) as CommerceOperationId[];

/** The schema for one operation, or undefined when the id is not canonical. */
export function operationSchema(id: string): z.ZodTypeAny | undefined {
  return Object.hasOwn(commerceOperations, id)
    ? commerceOperations[id as CommerceOperationId].input
    : undefined;
}

/**
 * How a caller reaches an operation (SRV-CM-12): the only transport-shaped thing a vertical ever sees.
 *
 * A vertical cannot import the server, so this type is the seam: the integrations service implements it, the commerce adapters consume it, and neither learns the other's internals.
 */
export type IntegrationOperationCaller = (
  orgId: string,
  operationId: string,
  input: unknown,
) => Promise<unknown>;
