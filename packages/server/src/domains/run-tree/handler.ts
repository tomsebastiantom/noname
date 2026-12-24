import type { Database } from "../../drizzle";
import type { RunRefRow } from "./schema";
import { createRunRef, getBudgetEnvelope } from "./service";
import type {
  CreateRunRefInput,
  RunActor,
  RunAuthorityInput,
  RunBudgetInput,
  RunChannel,
  RunKind,
} from "./types";

/**
 * What a pre-existing handler supplies when it starts a run (AR-B1).
 *
 * `permissions` are the real current delegating-user permissions the handler resolved (never a
 * default), `actor` is the handler's actor (a child may supply only the channel and inherit the
 * rest), and `agentType` / `registeredAgentId` identify an agent run. The handler never builds an
 * authority snapshot itself: composition supplies the catalogue/permission/channel derivation and
 * the policy budget, and this module calls the shared `createRunRef`.
 */
export type HandlerRunKind = Exclude<RunKind, "external_call">;

export interface HandlerRunInput {
  orgId: string;
  runId: string;
  kind: HandlerRunKind;
  parentRunId?: string | null;
  actor: RunActor;
  permissions: readonly string[];
  agentType?: string | null;
  registeredAgentId?: string | null;
  /** AR-B2: the resolved tool allowlist for an agent run (catalogue ∩ registration). */
  allowedTools?: readonly string[];
  /**
   * Resolved per-run token ceiling (the `llm` per-run limit: `min(user.runTokens, credential.runTokens)`
   * when a credential is selected). When present it is the run's policy budget; an agent child still
   * clamps to its parent's envelope. Absent, the composition's budget resolver decides (workflow runs).
   */
  tokenLimit?: number;
}

export interface HandlerRunTreeDeps {
  db: Database;
  /** Composition: current capability catalogue ∩ current permissions ∩ channel (capabilities domain). */
  authority: (input: {
    permissions: readonly string[];
    channel: RunChannel;
    kind: HandlerRunKind;
    /** AR-B2: the catalogue type for `kind: "agent"` (null for an untyped/legacy agent). */
    agentType?: string | null;
    /** AR-B2: the resolved tool allowlist for `kind: "agent"` (narrows the internal capability ceiling). */
    allowedTools?: readonly string[];
  }) => RunAuthorityInput;
  /** Composition: the existing per-run budget policy for this kind/agent type. */
  budget: (input: {
    orgId: string;
    kind: HandlerRunKind;
    agentType?: string | null;
    parentRunId?: string | null;
    /** The run's acting user (inherited on children); used for user/member policy scope. */
    userId?: string | null;
  }) => Promise<RunBudgetInput>;
}

export interface HandlerRunTree {
  create(input: HandlerRunInput): Promise<RunRefRow>;
}

export function createHandlerRunTree(deps: HandlerRunTreeDeps): HandlerRunTree {
  return {
    async create(input) {
      const authority = deps.authority({
        permissions: input.permissions,
        channel: input.actor.channel,
        kind: input.kind,
        ...(input.kind === "agent" ? { agentType: input.agentType ?? null } : {}),
        ...(input.kind === "agent" && input.allowedTools !== undefined
          ? { allowedTools: input.allowedTools }
          : {}),
      });
      const policyBudget: RunBudgetInput =
        input.tokenLimit !== undefined
          ? { tokenLimit: input.tokenLimit }
          : await deps.budget({
              orgId: input.orgId,
              kind: input.kind,
              ...(input.agentType ? { agentType: input.agentType } : {}),
              ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
              userId: input.actor.userId ?? null,
            });
      let budget: RunBudgetInput = policyBudget;
      if (input.parentRunId) {
        // A child envelope can never be larger than its parent's; clamp to the parent's stored
        // limit so a policy change between the two creations cannot make the child invalid.
        const parentEnvelope = await getBudgetEnvelope(deps.db, {
          orgId: input.orgId,
          runId: input.parentRunId,
        });
        if (parentEnvelope) {
          const costLimitMicros =
            policyBudget.costLimitMicros !== undefined &&
            policyBudget.costLimitMicros !== null &&
            parentEnvelope.costLimitMicros !== null
              ? Math.min(policyBudget.costLimitMicros, parentEnvelope.costLimitMicros)
              : policyBudget.costLimitMicros;
          budget = {
            tokenLimit: Math.min(policyBudget.tokenLimit, parentEnvelope.tokenLimit),
            ...(costLimitMicros !== undefined ? { costLimitMicros } : {}),
          };
        }
      }
      const runInput: CreateRunRefInput = {
        orgId: input.orgId,
        id: input.runId,
        kind: input.kind,
        parentRunId: input.parentRunId ?? null,
        agentType: input.agentType ?? null,
        registeredAgentId: input.registeredAgentId ?? null,
        actor: input.actor,
        authority,
        budget,
      };
      return createRunRef(deps.db, runInput);
    },
  };
}
