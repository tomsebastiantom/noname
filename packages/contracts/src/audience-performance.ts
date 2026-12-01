import { z } from "zod";

/**
 * The audience performance aggregate (an **analytics** surface, not the reports family).
 *
 * The client used to enforce this shape with a hand-written guard that also re-checked invariants the server maintains. The
 * shape and the invariants live here now, so the server's producer, the client's parser and the tests all read one description.
 */
/** The exposed-account threshold below which numbers are withheld. Declared once; the domain enforces the same value. */
export const MIN_AUDIENCE_SAMPLE_SIZE = 10;

export const audiencePerformanceSampleStatusSchema = z.enum([
  "insufficient_exposed_accounts",
  "outcomes_suppressed",
  "available",
]);

const countOrNull = z.number().int().nonnegative().nullable();

export const audienceBindingPerformanceSchema = z
  .object({
    audienceDefinitionVersion: z.number().int().positive().nullable(),
    bindingId: z.string().min(1),
    bindingVersion: z.number().int().positive(),
    sampleStatus: audiencePerformanceSampleStatusSchema,
    servedDecisionCount: countOrNull,
    renderedDecisionCount: countOrNull,
    exposedAccountCount: countOrNull,
    outcomeAccountCount: countOrNull,
    outcomeRate: z.number().min(0).max(1).nullable(),
  })
  .strict()
  .superRefine((binding, ctx) => {
    const requireNull = (fields: readonly string[]) => {
      for (const field of fields) {
        if (binding[field as keyof typeof binding] !== null) {
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: `${field} must be null when the sample is ${binding.sampleStatus}`,
          });
        }
      }
    };

    if (binding.sampleStatus === "insufficient_exposed_accounts") {
      requireNull([
        "servedDecisionCount",
        "renderedDecisionCount",
        "exposedAccountCount",
        "outcomeAccountCount",
        "outcomeRate",
      ]);
    }
    if (binding.sampleStatus === "outcomes_suppressed") {
      // Exposure is reportable at this status; only the outcome is withheld.
      requireNull(["outcomeAccountCount", "outcomeRate"]);
    }
    if (binding.sampleStatus === "available") {
      // An "available" row with a hole degrades the UI silently; every number is required.
      for (const field of [
        "servedDecisionCount",
        "renderedDecisionCount",
        "exposedAccountCount",
        "outcomeAccountCount",
        "outcomeRate",
      ] as const) {
        if (binding[field] === null) {
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: `${field} is required when the sample is available`,
          });
        }
      }
    }
    if (
      binding.renderedDecisionCount !== null &&
      binding.servedDecisionCount !== null &&
      binding.renderedDecisionCount > binding.servedDecisionCount
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["renderedDecisionCount"],
        message: "rendered decisions cannot exceed served decisions",
      });
    }
    if (
      binding.exposedAccountCount !== null &&
      binding.renderedDecisionCount !== null &&
      binding.exposedAccountCount > binding.renderedDecisionCount
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["exposedAccountCount"],
        message: "exposed accounts cannot exceed rendered decisions",
      });
    }
    if (
      binding.outcomeAccountCount !== null &&
      binding.exposedAccountCount !== null &&
      binding.outcomeAccountCount > binding.exposedAccountCount
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["outcomeAccountCount"],
        message: "outcome accounts cannot exceed exposed accounts",
      });
    }
  });

export const audiencePerformanceSummarySchema = z
  .object({
    audienceKey: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/, "Use a lowercase audience key"),
    from: z.string(),
    to: z.string(),
    rateLabel: z.literal("observational_not_causal"),
    rateDenominator: z.literal("exposedAccountCount"),
    // Reported so a reader can tell what "insufficient" compared against; the literal keeps wire and domain in step.
    minimumSampleSize: z.literal(MIN_AUDIENCE_SAMPLE_SIZE),
    bindings: z.array(audienceBindingPerformanceSchema),
  })
  .strict();

export type AudienceBindingPerformance = z.infer<typeof audienceBindingPerformanceSchema>;
export type AudiencePerformanceSampleStatus = z.infer<typeof audiencePerformanceSampleStatusSchema>;
export type AudiencePerformanceSummary = z.infer<typeof audiencePerformanceSummarySchema>;

/** The analytics surface that serves it, as a descriptor. */
export const audiencePerformanceRouteTable = {
  performance: {
    method: "GET",
    path: "/api/analytics/audiences/:key/performance",
    response: audiencePerformanceSummarySchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

export const audiencePerformanceRoutes = {
  performance: (key: string) => `/api/analytics/audiences/${encodeURIComponent(key)}/performance`,
} as const;
