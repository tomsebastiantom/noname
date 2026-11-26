import { z } from "zod";
import {
  stepIsBlocking,
  stepParametersSchema,
  WORKFLOW_CAPABILITIES_VERSION,
  WORKFLOW_LIMITS,
  WORKFLOW_STEP_SUMMARIES,
  WORKFLOW_STEP_TYPES,
  type WorkflowDriver,
  type WorkflowStepType,
} from "./document";

/**
 * The capability manifest: `GET /api/workflows/capabilities`.
 *
 * Every entry derives from `document.ts` — the step list is the schema's own key list, each parameter
 * schema is the one the validator uses, and the summaries live beside the schema. That is the point:
 * a builder or an agent cannot be offered a step the validator would reject, because there is only
 * one source. The drift test asserts the derived list still matches the schema.
 *
 * `notYet` is deliberate, not a TODO list. The epic's rule is that anything a tenant can describe is
 * either run or rejected at publish with the reason — so the reasons live here and in the error.
 */

export interface WorkflowStepCapability {
  type: WorkflowStepType;
  summary: string;
  /** Parks the run; forbidden on the inline driver. */
  blocking: boolean;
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

export interface WorkflowCapabilities {
  version: string;
  drivers: WorkflowDriverCapability[];
  steps: WorkflowStepCapability[];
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
      "JSONata conditions are the v1.1 vocabulary surface. Accepting one in v1 would publish a condition the runner cannot evaluate.",
    unlock: "RFC-WORKFLOW-004 vocabulary v1.1 (build sequence P2).",
  },
  {
    feature: "transform",
    reason:
      "Reshaping data is a vocabulary step in v1.1; today that would have to be an external action.",
    unlock: "P2, with `expr`.",
  },
  {
    feature: "foreach",
    reason: "Loops need a concurrency cap and a per-item budget that the runner does not have yet.",
    unlock: "P2.",
  },
  {
    feature: "retry",
    reason: "Retry/catch needs per-step failure semantics and a recorded attempt timeline.",
    unlock: "P2.",
  },
  {
    feature: "sub-workflow",
    reason: "Calling one workflow from another needs version pinning of the callee.",
    unlock: "P2.",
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
          "Advances synchronously inside the caller's request and must finish there, so it cannot park.",
        forbids: WORKFLOW_STEP_TYPES.filter(stepIsBlocking),
      },
    ],
    steps: WORKFLOW_STEP_TYPES.map((type) => ({
      type,
      summary: WORKFLOW_STEP_SUMMARIES[type],
      blocking: stepIsBlocking(type),
      parameters: z.toJSONSchema(stepParametersSchema(type), {
        io: "input",
      }) as Record<string, unknown>,
    })),
    limits: WORKFLOW_LIMITS,
    notYet: NOT_YET,
  };
}
