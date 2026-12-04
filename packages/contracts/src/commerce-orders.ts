import { z } from "zod";

/**
 * The commerce order shapes as the capability returns them (VER-06).
 *
 * Transcribed from the vertical's own `toOrderSummary` — the function that builds the payload — rather than from the client's copy of the type, which is what this module replaces.
 * `lineItems` stays `record<string, unknown>[]`: a line is whatever the checkout snapshot froze, and inventing a schema for it here would be a second authority over that snapshot.
 */

export const orderSummarySchema = z.object({
  id: z.string(),
  orderRef: z.string(),
  status: z.string(),
  paymentStatus: z.string(),
  fulfillmentStatus: z.string(),
  paymentRef: z.string().nullable(),
  amountMinor: z.number().int().nullable(),
  currency: z.string(),
  minorUnitExponent: z.number().int().nonnegative(),
  // Legacy rows answer `null` here; the parsed type is still an array, which is what the panels render.
  lineItems: z
    .array(z.record(z.string(), z.unknown()))
    .nullable()
    .transform((value) => value ?? []),
  /** `complete` when a frozen checkout snapshot backed the amounts; `partial` when they came from legacy context. */
  detailCompleteness: z.enum(["complete", "partial"]).optional(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  revision: z.number().int().nonnegative(),
});

/** The search page: one page of summaries plus the cursor for the next. */
export const orderPageSchema = z.object({
  items: z.array(orderSummarySchema),
  nextCursor: z.string().nullable(),
});

/** A single order with the evidence that explains it. */
export const orderDetailSchema = orderSummarySchema.extend({
  // Same tolerance: an order whose evidence could not be listed answers null or omits the arrays.
  evidenceRecords: z
    .array(z.unknown())
    .nullable()
    .optional()
    .transform((value) => value ?? []),
  evidenceLinks: z
    .array(z.unknown())
    .nullable()
    .optional()
    .transform((value) => value ?? []),
});

export type OrderSummaryDto = z.infer<typeof orderSummarySchema>;
export type OrderPageDto = z.infer<typeof orderPageSchema>;
export type OrderDetailDto = z.infer<typeof orderDetailSchema>;
