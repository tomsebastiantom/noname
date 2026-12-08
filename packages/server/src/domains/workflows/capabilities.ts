import { z } from "zod";
import {
  WORKFLOW_CAPABILITIES_VERSION,
  WORKFLOW_LIMITS,
  WORKFLOW_STEP_VARIANTS,
  type WorkflowDriver,
  type WorkflowStepType,
  workflowRetrySchema,
} from "./document";

/**
 * The capability manifest: `GET /api/workflows/capabilities`.
 *
 * Every entry derives from `document.ts`'s single step list — the step type, the summary, the
 * blocking trait and the parameter schema are the variant's own fields, and the JSON Schema is
 * generated from the same schema the validator uses. That is the point: a builder or an agent
 * cannot be offered a step the validator would reject, because there is only one source. A step
 * kind with no variant does not exist, so there is no drift for a test to catch.
 *
 * `notYet` is deliberate, not a TODO list. The epic's rule is that anything a tenant can describe is
 * either run or rejected at publish with the reason — so the reasons live here and in the error.
 */

export interface WorkflowStepCapability {
  type: WorkflowStepType;
  summary: string;
  /** Parks the run; forbidden on the inline driver. */
  blocking: boolean;
  /** Whether the validator accepts an explicit `next` on this kind (`false` for switch/foreach/end). */
  allowsNext: boolean;
  /** JSON Schema (input) for this step's parameters, generated from the validator's schema. */
  parameters: Record<string, unknown>;
}

export interface WorkflowDriverCapability {
  id: WorkflowDriver;
  summary: string;
  /** Steps this driver rejects at publish, if any. */
  forbids: WorkflowStepType[];
}

export interface WorkflowNotYet {
  feature: string;
  reason: string;
  unlock: string;
}

export interface WorkflowModifierCapability {
  name: "retry" | "catch";
  summary: string;
  /** JSON Schema (input) for the modifier's value, generated from the validator's schema. */
  parameters: Record<string, unknown>;
}

export interface WorkflowCapabilities {
  version: string;
  drivers: WorkflowDriverCapability[];
  steps: WorkflowStepCapability[];
  /** Fields every step may carry; not step types, and validated by the same grammar. */
  modifiers: WorkflowModifierCapability[];
  limits: typeof WORKFLOW_LIMITS;
  notYet: WorkflowNotYet[];
}

const NOT_YET: WorkflowNotYet[] = [
  {
    feature: "task",
    reason:
      "Tenant code needs a sandbox; RFC-WORKFLOW-007 records the decision and its price, and nothing above it blocks on it.",
    unlock: "The RFC-007 trigger: three flows in a quarter whose gap no composition step explains.",
  },
  {
    feature: "expr",
    reason:
      "JSONata conditions on a `switch` are not accepted yet: `transform` evaluates expressions, but a condition is a different surface and a half-evaluated guard is worse than a rejection.",
    unlock: "When an operator flow needs a comparison the declarative operators cannot express.",
  },
  {
    feature: "fork",
    reason:
      "Parallel branches and joins are later; most operator flows are linear with one branch.",
    unlock: "After the operator client shows a flow that needs it.",
  },
  {
    feature: "call",
    reason:
      "The escape hatch to Nango or the tenant's endpoint. RFC-002's algorithm and RFC-COMMS-005's v1 non-goals disagree; v1 ships without it and the runner will not accept it until that is resolved.",
    unlock: "P3 consumer, once reach is actually needed.",
  },
  {
    feature: "schedule-trigger",
    reason:
      "v1 triggers on an event only. A tenant cron is a scheduler feature (RFC-REPORTS-001 §tenant cron).",
    unlock: "When a flow needs a time-of-day start rather than an event.",
  },
  {
    feature: "manual-trigger",
    reason: "v1 runs from an event; operator-initiated runs are a client feature.",
    unlock: "P4 operator client.",
  },
];

export function workflowCapabilities(): WorkflowCapabilities {
  return {
    version: WORKFLOW_CAPABILITIES_VERSION,
    drivers: [
      {
        id: "durable",
        summary: "Persists the run and parks on a deadline; a worker resumes it. The default.",
        forbids: [],
      },
      {
        id: "inline",
        summary:
          "Advances synchronously inside the caller's request and must finish there, so it cannot park — neither directly, nor through a `wait` nested in a `foreach`, nor by calling a callee that parks.",
        forbids: WORKFLOW_STEP_VARIANTS.filter((variant) => variant.blocking).map(
          (variant) => variant.kind,
        ),
      },
    ],
    steps: WORKFLOW_STEP_VARIANTS.map((variant) => ({
      type: variant.kind,
      summary: variant.summary,
      blocking: variant.blocking,
      allowsNext: variant.allowsNext,
      parameters: z.toJSONSchema(variant.parameters, {
        io: "input",
      }) as Record<string, unknown>,
    })),
    modifiers: [
      {
        name: "retry",
        summary:
          "Total attempts including the first (1–5, default 1). Retries run immediately within the same tick; durable backoff is not claimed yet.",
        parameters: z.toJSONSchema(workflowRetrySchema, { io: "input" }) as Record<string, unknown>,
      },
      {
        name: "catch",
        summary:
          "Target taken when the attempts are exhausted, instead of failing the run. The error is stored as a fact under the step id.",
        parameters: { type: "string", description: "A step id or the literal `end`." },
      },
    ],
    limits: WORKFLOW_LIMITS,
    notYet: NOT_YET,
  };
}
