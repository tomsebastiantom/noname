import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * AI agent tasks and registered agents (CON-01).
 *
 * A task is a proposal: status, the prompt, the model's output, and the audit records that say who created, approved or rejected it.
 * The domain holds `Date`s inside those records; the wire carries ISO strings.
 */
export const agentTaskAuditDtoSchema = z.object({
  // The same closed vocabulary as `ActorType` in `@noname/auth`, declared here because contracts must not import server identity.
  actorType: z.enum(["human", "agent", "service"]),
  actorId: z.string(),
  onBehalfOf: z.string().nullable(),
  at: z.string(),
});

export const agentTaskTypeSchema = z.enum([
  "generate_layout",
  "generate_content",
  "generate_aggregate_type",
  "analyze_analytics",
  "orchestrate",
]);

export const agentTaskStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "approved",
  "rejected",
]);

export type AgentTaskTypeDto = z.infer<typeof agentTaskTypeSchema>;
export type AgentTaskStatusDto = z.infer<typeof agentTaskStatusSchema>;

export const agentTaskDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  type: agentTaskTypeSchema,
  status: agentTaskStatusSchema,
  prompt: z.string(),
  input: z.record(z.string(), z.unknown()),
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  model: z.string().nullable(),
  tokens: z.number().int().nullable(),
  /** When the current run last reported progress (SRV-EX-01); null before it starts. */
  heartbeatAt: z.coerce.date().nullable().optional(),
  /** How the spend policy judged this run (SRV-EX-09); null before it ran. */
  usageBudgetState: z.enum(["ok", "warned", "blocked", "stopped"]).nullable().optional(),
  /**
   * Which kill switch stopped this run before it started (F2), if any.
   *
   * A run blocked at enqueue never becomes a row, so this is only non-null when the switch was flipped between the
   * enqueue and the worker starting the run — the run state itself is the record the operator sees.
   */
  killSwitch: z.enum(["tenant", "agent"]).nullable().optional(),
  registeredAgentId: z.string().nullable(),
  createdBy: agentTaskAuditDtoSchema.nullable(),
  approvedBy: agentTaskAuditDtoSchema.nullable(),
  rejectedBy: agentTaskAuditDtoSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** One cursor page of agent tasks, newest first (`createdAt DESC, id DESC`). */
export const agentTaskPageSchema = cursorPageSchema(agentTaskDtoSchema);

/** The task-list query: domain filters plus the standard `limit`/`cursor` fields. Strict: `offset` is refused. */
export const agentTaskListQuerySchema = z.strictObject({
  status: agentTaskStatusSchema.optional(),
  type: agentTaskTypeSchema.optional(),
  layoutDocumentId: z.string().trim().min(1).max(128).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

/** One layout restored by a rejection: the document, its restored spec, and a label for the operator. */
export const agentRevertedLayoutDtoSchema = z.object({
  layoutDocumentId: z.string(),
  spec: z.record(z.string(), z.unknown()),
  label: z.string(),
});

/** A rejection that also reverted layout patches reports what it restored. */
export const agentTaskRejectionDtoSchema = agentTaskDtoSchema.extend({
  revertedLayouts: z.array(agentRevertedLayoutDtoSchema),
});

export const registeredAgentDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  slug: z.string(),
  label: z.string(),
  ownerUserId: z.string(),
  /**
   * Resolved owner identity for display. Optional because the register response and older callers do not resolve it;
   * `ownerUserId` remains the stable ownership key. Email is withheld when the viewer may not see the team roster.
   */
  owner: z
    .object({
      displayName: z.string().nullable(),
      email: z.string().nullable(),
    })
    .nullable()
    .optional(),
  zitadelAgentUserId: z.string().nullable(),
  allowedTools: z.array(z.string()),
  /** The catalogue type the agent is built from (F1); absent on agents registered before the column existed. */
  agentType: z.string().nullable().optional(),
  /**
   * Whether the tenant or this agent's kill switch is currently on (F2). Optional because the column is derived:
   * a caller that does not read the switch table must not be forced to invent `false`.
   */
  paused: z.boolean().optional(),
  createdAt: z.string(),
});

/** One cursor page of registered agents, ordered `slug ASC, id ASC`. */
export const registeredAgentsPageSchema = cursorPageSchema(registeredAgentDtoSchema);

/**
 * The registry list query: an optional `mine` scope (the caller's owned agents, for the
 * non-admin "can I create a run?" check) plus the standard `limit`/`cursor` fields. Strict:
 * `offset` is refused.
 */
export const agentRegistryListQuerySchema = z.strictObject({
  mine: z.literal("true").optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

/** A minted delegated token: the credential, when it expires, and what it may do. */
export const mintedAgentTokenDtoSchema = z.object({
  token: z.string(),
  /** Unix epoch **seconds** — the token's absolute expiry, not a duration. */
  expiresAt: z.number().int(),
  permissions: z.array(z.string()),
});

export const agentOkDtoSchema = z.object({ ok: z.literal(true) });

export type MintedAgentTokenDto = z.infer<typeof mintedAgentTokenDtoSchema>;
export type AgentTaskDto = z.infer<typeof agentTaskDtoSchema>;
export type RegisteredAgentDto = z.infer<typeof registeredAgentDtoSchema>;

/**
 * The draft vocabulary an agent may propose (RFC-AGENTIC-OPERATING-LAYER §5).
 *
 * A draft is the only shape an agent-authored change takes: the agent writes a proposal, a person reviews the
 * diff, and apply is a separate transition that goes through the human write path. `template` is a notification
 * email template, which is stored as a content entry and applied through the content service.
 */
export const AGENT_DRAFT_KINDS = [
  "layout",
  "content",
  "aggregate_type",
  "audience",
  "template",
] as const;

export const agentDraftKindSchema = z.enum(AGENT_DRAFT_KINDS);
export const agentDraftStatusSchema = z.enum(["draft", "approved", "applied", "rejected"]);

export type AgentDraftKind = z.infer<typeof agentDraftKindSchema>;
export type AgentDraftStatus = z.infer<typeof agentDraftStatusSchema>;

/**
 * The 8-agent catalogue: the groundwork F1 asks for (a vocabulary, not a UI).
 *
 * `draftKinds` is the allowlist a catalogue agent may propose. An agent typed `analyst` has none because it is
 * read-only; an unknown/legacy agent (no `agentType`) is not constrained here, which keeps every existing
 * registered agent working.
 */
export const agentCatalogueEntrySchema = z.object({
  /** Stable aggregate name; a draft's `agentType` points here. */
  type: z.string(),
  label: z.string(),
  summary: z.string(),
  draftKinds: z.array(agentDraftKindSchema),
  /** The tool ids (as the executor names them) the agent is built from. */
  tools: z.array(z.string()),
});

export const agentCatalogueDtoSchema = z.object({
  agents: z.array(agentCatalogueEntrySchema),
  draftKinds: z.array(agentDraftKindSchema),
});

export type AgentCatalogueEntry = z.infer<typeof agentCatalogueEntrySchema>;

/**
 * The tools that write live tenant state the moment they run.
 *
 * A typed agent's ceiling must never contain one (F4 D10): a catalogue entry is the *propose* surface, and a live
 * write reachable by a typed agent is a second path around the draft invariant. The live editor keeps both on its
 * untyped/default path, unchanged — this list exists so the drift test can say so mechanically instead of by memory.
 */
export const LIVE_WRITE_TOOLS = ["patchLayoutDraft", "updateDraftField"] as const;

export type LiveWriteTool = (typeof LIVE_WRITE_TOOLS)[number];

/**
 * The catalogue in its **target state** (F4 §5.2): declared once, here, while the tool modules land in the six agent
 * lanes. One declaration is safe only because two drift tests check it from both sides —
 * `catalogue-live-write-tools` (green from L36) and `catalogue-tools-registered` (green once every named tool exists).
 *
 * The names are the executor's tool ids, not prose. `generateStateMachineDraft` is the automation generator's real id:
 * the plan's pre-L34 wording named the same draft kind (`aggregate_type`) and its tool.
 */
export const AGENT_CATALOGUE: readonly AgentCatalogueEntry[] = [
  {
    type: "automation",
    label: "Automation agent",
    summary: "Turns a sentence into an aggregate definition, its templates and its audience rule.",
    draftKinds: ["aggregate_type", "template", "audience"],
    tools: ["generateStateMachineDraft", "generateContentDraft", "readDocument"],
  },
  {
    type: "site_builder",
    label: "Site builder agent",
    summary: "A landing page as a layout and content draft, per locale.",
    draftKinds: ["layout", "content"],
    // D10: the live editor write is gone from the typed ceiling; the untyped editor path keeps it.
    tools: ["readContentInventory", "generateLayoutDraft", "generateContentDraft", "readDocument"],
  },
  {
    type: "audience",
    label: "Audience agent",
    summary: "A validated audience rule for people who did (or did not) do something.",
    draftKinds: ["audience"],
    tools: ["readActivityTypes", "readReportDataset", "generateAudienceDraft"],
  },
  {
    type: "migration",
    label: "Migration agent",
    summary: "Maps an external site into page and content drafts plus a redirect map.",
    draftKinds: ["layout", "content"],
    tools: [
      // L43 owns the implementation; the catalogue names it now, which is what makes the gap visible (§5.2).
      "readExternalSite",
      "readContentInventory",
      "generateLayoutDraft",
      "generateContentDraft",
      "generateRedirectMapDraft",
    ],
  },
  {
    type: "localization",
    label: "Localization agent",
    summary: "Translated content drafts, with legal pages flagged for a human.",
    draftKinds: ["content"],
    tools: ["readContentInventory", "readDocument", "generateTranslatedContentDraft"],
  },
  {
    type: "ops",
    label: "Ops agent",
    summary: "The follow-up loop: queued messages, escalation steps and the audience they target.",
    draftKinds: ["aggregate_type", "template", "audience"],
    tools: [
      "readReportDataset",
      "readDeliveries",
      "generateTemplateDraft",
      "generateStateMachineDraft",
      "generateAudienceDraft",
    ],
  },
  {
    type: "analyst",
    label: "Analyst agent",
    summary: "Read-only answers with queries and segments; it proposes no change.",
    draftKinds: [],
    tools: [
      "readAnalytics",
      "readReportDataset",
      "readOrders",
      "readReplaySessions",
      "readFeatureFlags",
      "readDocument",
    ],
  },
  {
    type: "inbox_reply",
    label: "Inbox/reply agent",
    summary: "A draft reply a person sends, written from an inbound message.",
    draftKinds: ["template"],
    tools: ["generateContentDraft"],
  },
];

/** Every tool name the catalogue names, deduplicated — the left-hand side of the registration drift test. */
export const AGENT_CATALOGUE_TOOL_IDS: readonly string[] = [
  ...new Set(AGENT_CATALOGUE.flatMap((entry) => entry.tools)),
].sort();

const agentCatalogueByType = new Map(AGENT_CATALOGUE.map((entry) => [entry.type, entry]));

/** The catalogue entry for an agent type, or null when the type is unknown. */
export function agentCatalogueEntry(type: string): AgentCatalogueEntry | null {
  return agentCatalogueByType.get(type) ?? null;
}

/** One leaf of a draft's structural diff: the path, what changed, and the two values. */
export const agentDraftDiffEntrySchema = z.object({
  path: z.string(),
  change: z.enum(["added", "removed", "changed"]),
  before: z.unknown(),
  after: z.unknown(),
});

/**
 * The review surface: what the draft would change relative to live state.
 *
 * `drifted` is true when the live target changed after the draft was written; apply refuses a drifted draft
 * unless the caller explicitly forces it, so a review can never silently overwrite someone else's edit.
 */
export const agentDraftDiffDtoSchema = z.object({
  /** Whether there was a live value to diff against at review time. */
  hasBase: z.boolean(),
  baseHash: z.string().nullable(),
  currentHash: z.string().nullable(),
  drifted: z.boolean(),
  entries: z.array(agentDraftDiffEntrySchema),
  /** True when the diff stopped at the entry cap; the payload is still complete. */
  truncated: z.boolean(),
});

export const agentDraftDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  taskId: z.string().nullable(),
  registeredAgentId: z.string().nullable(),
  /** A catalogue type when the producer declared one. */
  agentType: z.string().nullable(),
  kind: agentDraftKindSchema,
  status: agentDraftStatusSchema,
  /** One-line "what will change", written when the draft is proposed. */
  summary: z.string(),
  payload: z.record(z.string(), z.unknown()),
  /** Hash of the live value at proposal time; null for a create. */
  baseHash: z.string().nullable(),
  /** What apply produced (a layout id, an aggregate name, a content id, `key@vN`). */
  appliedRef: z.string().nullable(),
  /** When an apply took its claim (F1 review round); non-null while an apply is in flight or after a crash. */
  applyClaimedAt: z.string().nullable().optional(),
  createdBy: agentTaskAuditDtoSchema.nullable(),
  approvedBy: agentTaskAuditDtoSchema.nullable(),
  appliedBy: agentTaskAuditDtoSchema.nullable(),
  rejectedBy: agentTaskAuditDtoSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Present on the review route only, where live state is read to compute it. */
  diff: agentDraftDiffDtoSchema.nullable().optional(),
});

/** One cursor page of agent drafts, newest first (`createdAt DESC, id DESC`). */
export const agentDraftPageSchema = cursorPageSchema(agentDraftDtoSchema);

export const agentDraftListQuerySchema = z.strictObject({
  status: agentDraftStatusSchema.optional(),
  kind: agentDraftKindSchema.optional(),
  taskId: z.string().trim().min(1).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

/**
 * A kill switch is on when `enabled` is true; a missing row is the current behaviour (nothing stopped).
 *
 * Per tenant (`scope: "tenant"`, `agentId: null`) stops every run in the org; per agent
 * (`scope: "agent"`) stops only runs of that registered agent.
 */
export const agentKillSwitchScopeSchema = z.enum(["tenant", "agent"]);

export const agentKillSwitchDtoSchema = z.object({
  orgId: z.string(),
  scope: agentKillSwitchScopeSchema,
  agentId: z.string().nullable(),
  enabled: z.boolean(),
  reason: z.string().nullable(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string(),
});

/** One cursor page of kill switches, ordered `scope DESC, createdAt ASC, id ASC` (tenant row first). */
export const agentKillSwitchesPageSchema = cursorPageSchema(agentKillSwitchDtoSchema);

/** The kill-switch list query: the standard `limit`/`cursor` fields only. Strict: `offset` is refused. */
export const agentKillSwitchListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

/**
 * The runtime half of a tenant/agent policy (AR-F1): rate, concurrency and the model/provider ceiling.
 *
 * Every field is optional so an overlapping layer (org, agent, channel, enterprise) can name only what it changes;
 * the resolver in `kernel/runtime/runtime-policy.ts` merges field by field. A missing list means "no extra ceiling",
 * never "allow nothing" — the shipped default allows every model the deployment gateway already allows.
 */
export const agentRuntimeOverridesSchema = z.object({
  /** Concurrent runs/advances allowed in this scope. The org's value is a hard ceiling; scope values nest inside it. */
  maxConcurrentRuns: z.number().int().positive().optional(),
  /** Sustained new runs per minute. */
  runsPerMinute: z.number().int().positive().optional(),
  /** Bucket capacity; omitted means `runsPerMinute` (the old fixed-window allowance as a burst). */
  burst: z.number().int().positive().optional(),
  /** `provider/model` specs allowed to run in this scope; omitted means the deployment allowlist is the only limit. */
  allowedModels: z.array(z.string().trim().min(1)).min(1).optional(),
  /** Model provider names allowed in this scope. */
  allowedProviders: z.array(z.string().trim().min(1)).min(1).optional(),
});

export type AgentRuntimeOverrides = z.infer<typeof agentRuntimeOverridesSchema>;

/**
 * The tenant's org-wide runtime policy, plus optional per-channel overrides (`worker`, `workflow`, `mcp`).
 *
 * Stored in `tenant_settings.agentRuntimePolicy`. Per-agent overrides live beside the existing budget caps in
 * `agentPolicies`; the enterprise/operator override is deployment env, never tenant-editable.
 */
export const agentRuntimePolicySchema = agentRuntimeOverridesSchema.extend({
  channels: z.record(z.string().trim().min(1), agentRuntimeOverridesSchema).optional(),
});

export type AgentRuntimePolicy = z.infer<typeof agentRuntimePolicySchema>;

/**
 * The PUT body shape for the runtime-policy block. The whole block may be explicitly `null` to
 * clear it (the route applies `.nullable()`), and individual per-channel entries may be `null` to
 * clear that channel; root fields themselves are not nullable. An omitted block preserves the
 * stored policy. Validating before the merge is what keeps an invalid value from being persisted
 * and failing the response.
 */
export const agentRuntimePolicyUpdateSchema = agentRuntimeOverridesSchema.extend({
  channels: z.record(z.string().trim().min(1), agentRuntimeOverridesSchema.nullable()).optional(),
});

/**
 * One agent's own policy, over and above the tenant's org-wide one (F4 D5), plus the AR-F1 runtime fields.
 *
 * Stored in `tenant_settings.agentPolicies`, keyed by catalogue type — `tenant_settings` is a documents row, so a
 * policy is tenant configuration, not a schema change (**no migration**). Every field is optional: an omitted field
 * falls back, it does not disable the ceiling or the runtime limit.
 */
export const agentPolicySchema = agentRuntimeOverridesSchema.extend({
  /** Tokens allowed for one run of this agent type. Falls back to the tenant's `agentBudget.runCeiling`. */
  runCeiling: z.number().int().positive().optional(),
  /** Tokens per period for runs of this type. Falls back to the tenant's `agentBudget.monthlyBudget`. */
  monthlyBudget: z.number().int().positive().optional(),
  /** Tool calls one run of this type may execute; crossing it stops the run with `action_ceiling`. */
  actionsPerRun: z.number().int().positive().optional(),
});

export type AgentPolicy = z.infer<typeof agentPolicySchema>;

/** The PUT body shape for per-agent policy entries; a `null` entry clears that agent's overrides. */
export const agentPoliciesUpdateSchema = z.record(
  z.string().trim().min(1),
  agentPolicySchema.nullable(),
);

/** The stored per-type policy map: catalogue type → that type's overrides. */
export const agentPoliciesSchema = z.record(z.string(), agentPolicySchema);

export type AgentPolicies = z.infer<typeof agentPoliciesSchema>;

/**
 * One type's policy **resolved**: every field present.
 *
 * The API exposes this resolved form (not the stored one) so the console and the guard cannot disagree about what
 * "the ceiling for `analyst`" means — the same reason `spend.ts` exists at all (F4 §5.4).
 */
export const resolvedAgentPolicySchema = z.object({
  runCeiling: z.number().int().positive(),
  monthlyBudget: z.number().int().positive(),
  actionsPerRun: z.number().int().positive(),
  runsPerMinute: z.number().int().positive(),
});

export type ResolvedAgentPolicy = z.infer<typeof resolvedAgentPolicySchema>;

/** The agents API (mounted at `/api/agents`), as descriptors. */
/**
 * AR-AA1 effect approval model (RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW §6).
 *
 * A park creates one request with one item per concrete guarded call. An item binds the
 * human decision to the provider `toolCallId` and the canonical `argsHash` of the parsed
 * arguments, so a decision can never be reused for a different call or different arguments.
 */
export const agentApprovalRequestStatusSchema = z.enum([
  "pending",
  "partially_decided",
  "resolved",
  "cancelled",
  "expired",
]);
export type AgentApprovalRequestStatus = z.infer<typeof agentApprovalRequestStatusSchema>;

export const agentApprovalItemDecisionSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
]);
export type AgentApprovalItemDecision = z.infer<typeof agentApprovalItemDecisionSchema>;

/**
 * Effect classes a decision can guard. `legacy` is only produced by migration 0020 for a
 * historical `agent_approvals` row that predates effect binding; it is never a new approval.
 */
export const agentApprovalEffectSchema = z.enum(["external_effect", "live_write", "legacy"]);
export type AgentApprovalEffect = z.infer<typeof agentApprovalEffectSchema>;

export const agentApprovalItemDtoSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  tool: z.string(),
  toolCallId: z.string(),
  argsHash: z.string(),
  argsPreview: z.record(z.string(), z.unknown()),
  effect: agentApprovalEffectSchema,
  decision: agentApprovalItemDecisionSchema,
  /** Projected per viewer from the review gate and any declared effect permission. */
  canDecide: z.boolean(),
  reason: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
});
export type AgentApprovalItemDto = z.infer<typeof agentApprovalItemDtoSchema>;

export const agentApprovalRequestDtoSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  runId: z.string(),
  status: agentApprovalRequestStatusSchema,
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  items: z.array(agentApprovalItemDtoSchema),
  /** True only when this viewer may decide every still-pending item of the request. */
  canDecide: z.boolean(),
});
export type AgentApprovalRequestDto = z.infer<typeof agentApprovalRequestDtoSchema>;

/** `GET /api/agents/tasks/:id/approval-requests` (RFC §8.2). */
export const agentApprovalRequestListDtoSchema = z.object({
  requests: z.array(agentApprovalRequestDtoSchema),
});

/** One item decision in a batch; `reason` is optional operator context. */
export const agentApprovalDecisionSchema = z.strictObject({
  itemId: z.string().trim().min(1),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().max(1_000).nullable().optional(),
});

/**
 * Decision body. Either explicit item decisions, or all-or-nothing `approveAll`/`rejectAll`.
 * Both forms together are refused: the batch is one operation, not two overlapping ones.
 */
export const agentApprovalDecisionInputSchema = z
  .strictObject({
    decisions: z.array(agentApprovalDecisionSchema).min(1).max(100).optional(),
    approveAll: z.literal(true).optional(),
    rejectAll: z.literal(true).optional(),
  })
  .superRefine((value, ctx) => {
    const modes = [
      value.decisions !== undefined,
      value.approveAll === true,
      value.rejectAll === true,
    ].filter(Boolean).length;
    if (modes !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "send exactly one of decisions, approveAll or rejectAll",
      });
    }
  });
export type AgentApprovalDecisionInput = z.infer<typeof agentApprovalDecisionInputSchema>;

export const agentApprovalDecisionResultSchema = z.object({
  request: agentApprovalRequestDtoSchema,
  /** True only when this decision completed the request and won the task resume CAS. */
  resumed: z.boolean(),
});
export type AgentApprovalDecisionResult = z.infer<typeof agentApprovalDecisionResultSchema>;

/** `GET /api/agents/authority?agentType=…` (RFC §8.1). */
export const agentAuthorityQuerySchema = z.strictObject({
  agentType: z.string().trim().min(1).max(64),
});

export const agentAuthorityCannotSchema = z.object({
  kind: z.string(),
  reason: z.string(),
});

export const agentAuthoritySummaryDtoSchema = z.object({
  agentType: z.string(),
  actor: z.object({ userId: z.string() }),
  /** Tools inside the actor's I1 ceiling, in catalogue order. Server-computed; never inferred by the client. */
  allowedTools: z.array(z.string()),
  canPropose: z.boolean(),
  /** Draft kind → whether this actor may apply that kind (the human draft-kind permission). */
  canApply: z.record(z.string(), z.boolean()),
  cannot: z.array(agentAuthorityCannotSchema),
});
export type AgentAuthoritySummaryDto = z.infer<typeof agentAuthoritySummaryDtoSchema>;

/** One draft inside the grouped run review (RFC §8.3). */
export const agentRunReviewDraftDtoSchema = z.object({
  id: z.string(),
  kind: agentDraftKindSchema,
  operation: z.string(),
  status: agentDraftStatusSchema,
  validated: z.boolean(),
  summary: z.string(),
  /** What apply produced for this draft (layout/content document id), or null before it is applied. */
  appliedRef: z.string().nullable(),
  title: z.string().nullable(),
  locale: z.string().nullable(),
  target: z.string().nullable(),
  /** The human permission the apply route takes for this kind; null when the kind has no applier. */
  applyPermission: z.string().nullable(),
  canApprove: z.boolean(),
  canApply: z.boolean(),
  diff: agentDraftDiffDtoSchema.nullable(),
});
export type AgentRunReviewDraftDto = z.infer<typeof agentRunReviewDraftDtoSchema>;

export const agentReviewRequestStatusSchema = z.enum(["open", "resolved"]);
export type AgentReviewRequestStatus = z.infer<typeof agentReviewRequestStatusSchema>;

export const agentReviewRequestDtoSchema = z.object({
  id: z.string(),
  runId: z.string(),
  draftIds: z.array(z.string()),
  requestedBy: z.string(),
  requestedAt: z.string(),
  status: agentReviewRequestStatusSchema,
  note: z.string().nullable(),
});
export type AgentReviewRequestDto = z.infer<typeof agentReviewRequestDtoSchema>;

export const agentRunReviewDtoSchema = z.object({
  run: z.object({ id: z.string(), status: agentTaskStatusSchema }),
  drafts: z.array(agentRunReviewDraftDtoSchema),
  canApplyAll: z.boolean(),
  /** The viewer can publish this run's applied page drafts as one page (address + layout/content + route). */
  canPublishPage: z.boolean(),
  /** The viewer can open the private visual-editor preview of the applied page drafts. */
  canPreviewPage: z.boolean(),
  review: z.object({
    requested: z.boolean(),
    requestId: z.string().nullable(),
    status: agentReviewRequestStatusSchema.nullable(),
    requestedBy: z.string().nullable(),
    requestedAt: z.string().nullable(),
    note: z.string().nullable(),
  }),
});
export type AgentRunReviewDto = z.infer<typeof agentRunReviewDtoSchema>;

/** The optional page target captured on a page-building run's input. */
export const agentPageAddressSchema = z.object({
  path: z.string().trim().min(1).max(2048),
  locale: z.string().trim().min(1).max(35),
});
export type AgentPageAddress = z.infer<typeof agentPageAddressSchema>;

/** The one-action page publication result: the route is created only after the layout/content are live. */
export const agentPagePublishResultSchema = z.object({
  runId: z.string(),
  path: z.string(),
  locale: z.string(),
  layoutId: z.string(),
  layoutRef: z.string(),
  contentRef: z.string().nullable(),
  routeId: z.string(),
  layoutPublished: z.boolean(),
  contentPublished: z.boolean(),
});
export type AgentPagePublishResult = z.infer<typeof agentPagePublishResultSchema>;

/** `POST /api/agents/runs/:runId/drafts/apply` body (RFC §8.3). */
export const agentRunDraftApplyInputSchema = z.strictObject({
  draftIds: z.array(z.string().trim().min(1)).min(1).max(100),
});

export const agentRunDraftApplyResultSchema = z.object({
  draftId: z.string(),
  ok: z.boolean(),
  draft: agentDraftDtoSchema.nullable(),
  error: z.string().nullable(),
});

export const agentRunDraftApplyResultDtoSchema = z.object({
  results: z.array(agentRunDraftApplyResultSchema),
});
export type AgentRunDraftApplyResultDto = z.infer<typeof agentRunDraftApplyResultDtoSchema>;

/** `POST /api/agents/runs/:runId/request-review` body (RFC §8.3). */
export const agentReviewRequestInputSchema = z.strictObject({
  draftIds: z.array(z.string().trim().min(1)).max(100).optional(),
  note: z.string().max(1_000).optional(),
});

/** One queue row: the open review request plus the viewer's projected actions. */
export const agentReviewQueueEntrySchema = z.object({
  id: z.string(),
  runId: z.string(),
  runStatus: agentTaskStatusSchema.nullable(),
  requestedBy: z.string(),
  requestedAt: z.string(),
  note: z.string().nullable(),
  drafts: z.array(agentRunReviewDraftDtoSchema),
  canReview: z.boolean(),
  canApplyAll: z.boolean(),
});
export type AgentReviewQueueEntry = z.infer<typeof agentReviewQueueEntrySchema>;

export const agentReviewQueueDtoSchema = z.object({
  reviews: z.array(agentReviewQueueEntrySchema),
});
export type AgentReviewQueueDto = z.infer<typeof agentReviewQueueDtoSchema>;

/** The tenant's spend situation for the current period (SRV-EX-09). */
export const agentBudgetStatusDtoSchema = z.object({
  spend: z.number().int().nonnegative(),
  periodStart: z.coerce.date(),
  state: z.enum(["ok", "warned", "blocked", "stopped"]),
  policy: z.object({
    runCeiling: z.number().int().positive(),
    monthlyBudget: z.number().int().positive(),
    warnAtPercent: z.number().int().min(1).max(100),
    inflightOnExhaustion: z.enum(["stop", "finish"]),
  }),
  /**
   * The effective policy per catalogue type (F4 §5.4), resolved field by field over `policy` and the platform
   * defaults. Present so an operator reading the budget route sees exactly the numbers the guard enforces.
   */
  agentPolicies: z.record(z.string(), resolvedAgentPolicySchema),
});

export const agentRouteTable = {
  registry: {
    method: "GET",
    path: "/api/agents/registry",
    query: agentRegistryListQuerySchema,
    response: registeredAgentsPageSchema,
  },
  register: {
    method: "POST",
    path: "/api/agents/registry",
    response: registeredAgentDtoSchema,
  },
  deleteAgent: { method: "DELETE", path: "/api/agents/registry/:id", response: agentOkDtoSchema },
  budget: {
    method: "GET",
    path: "/api/agents/budget",
    response: agentBudgetStatusDtoSchema,
  },
  // AR-AA1: effect approvals bound to a concrete call (RFC §8.2).
  approvalRequests: {
    method: "GET",
    path: "/api/agents/tasks/:id/approval-requests",
    response: agentApprovalRequestListDtoSchema,
  },
  decideApprovalRequest: {
    method: "POST",
    path: "/api/agents/tasks/:id/approval-requests/:requestId/decisions",
    response: agentApprovalDecisionResultSchema,
  },
  // AR-AA1: server-computed authority ceiling for start surfaces (RFC §8.1).
  authority: {
    method: "GET",
    path: "/api/agents/authority",
    query: agentAuthorityQuerySchema,
    response: agentAuthoritySummaryDtoSchema,
  },
  // AR-AA1: grouped draft review/apply/request-review and reviewer queue (RFC §8.3).
  runReview: {
    method: "GET",
    path: "/api/agents/runs/:runId/review",
    response: agentRunReviewDtoSchema,
  },
  applyRunDrafts: {
    method: "POST",
    path: "/api/agents/runs/:runId/drafts/apply",
    response: agentRunDraftApplyResultDtoSchema,
  },
  requestRunReview: {
    method: "POST",
    path: "/api/agents/runs/:runId/request-review",
    response: agentReviewRequestDtoSchema,
  },
  publishPage: {
    method: "POST",
    path: "/api/agents/runs/:runId/publish-page",
    response: agentPagePublishResultSchema,
  },
  reviews: {
    method: "GET",
    path: "/api/agents/reviews",
    response: agentReviewQueueDtoSchema,
  },
  mintToken: {
    method: "POST",
    path: "/api/agents/registry/:id/token",
    response: mintedAgentTokenDtoSchema,
  },
  grantCollectionEditor: {
    method: "PUT",
    path: "/api/agents/registry/:id/collections/:collection/editors",
    response: agentOkDtoSchema,
  },
  grantDocumentEditor: {
    method: "PUT",
    path: "/api/agents/registry/:id/documents/:documentId/editors",
    response: agentOkDtoSchema,
  },
  createTask: { method: "POST", path: "/api/agents/tasks", response: agentTaskDtoSchema },
  tasks: {
    method: "GET",
    path: "/api/agents/tasks",
    query: agentTaskListQuerySchema,
    response: agentTaskPageSchema,
  },
  task: { method: "GET", path: "/api/agents/tasks/:id", response: agentTaskDtoSchema },
  approveTask: {
    method: "PUT",
    path: "/api/agents/tasks/:id/approve",
    response: agentTaskDtoSchema,
  },
  rejectTask: {
    method: "PUT",
    path: "/api/agents/tasks/:id/reject",
    response: agentTaskDtoSchema,
  },
  // F1: the review surface an operator reads before applying an agent-authored change.
  catalogue: {
    method: "GET",
    path: "/api/agents/catalogue",
    response: agentCatalogueDtoSchema,
  },
  drafts: {
    method: "GET",
    path: "/api/agents/drafts",
    query: agentDraftListQuerySchema,
    response: agentDraftPageSchema,
  },
  draft: { method: "GET", path: "/api/agents/drafts/:id", response: agentDraftDtoSchema },
  approveDraft: {
    method: "POST",
    path: "/api/agents/drafts/:id/approve",
    response: agentDraftDtoSchema,
  },
  applyDraft: {
    method: "POST",
    path: "/api/agents/drafts/:id/apply",
    response: agentDraftDtoSchema,
  },
  rejectDraft: {
    method: "POST",
    path: "/api/agents/drafts/:id/reject",
    response: agentDraftDtoSchema,
  },
  // F2: the per-tenant and per-agent stops, and their current state.
  killSwitches: {
    method: "GET",
    path: "/api/agents/kill-switches",
    query: agentKillSwitchListQuerySchema,
    response: agentKillSwitchesPageSchema,
  },
  setKillSwitch: {
    method: "PUT",
    path: "/api/agents/kill-switches",
    response: agentKillSwitchDtoSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    response: z.ZodTypeAny;
    query?: z.ZodTypeAny;
  }
>;

/**
 * The effect class of every agent tool (RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW §5).
 *
 * One table replaces the old two-way read/approval split: reads and `generate*Draft` proposals
 * are inert and auto within the actor ceiling; live writes and external effects are approved per
 * concrete call after the model chose its arguments; publishing/sending is denied for agents and
 * remains a human route. `draft_apply` is not an agent tool at all — it is the human apply route.
 */
export const AGENT_TOOL_EFFECT_CLASSES = [
  "read",
  "propose",
  "external_effect",
  "live_write",
  "publish_send",
] as const;
export type AgentToolEffectClass = (typeof AGENT_TOOL_EFFECT_CLASSES)[number];

export const AGENT_TOOL_EFFECTS: Record<string, AgentToolEffectClass> = {
  // Reads. Every one resolves its org and its ids inside the run's org (F4 D9) and caps its own row count.
  readAnalytics: "read",
  readDocument: "read",
  listFolderDocuments: "read",
  readContentInventory: "read",
  readActivityTypes: "read",
  readReportDataset: "read",
  readOrders: "read",
  readDeliveries: "read",
  readReplaySessions: "read",
  readFeatureFlags: "read",
  // An external read, but egress: it answers only through a tenant-connected binding (F4 §5.3).
  readExternalSite: "read",
  // Proposals are inert drafts; the human review of the generated draft is the consent to apply it.
  generateLayoutDraft: "propose",
  generateContentDraft: "propose",
  generateStateMachineDraft: "propose",
  generateAudienceDraft: "propose",
  generateTemplateDraft: "propose",
  generateTranslatedContentDraft: "propose",
  generateRedirectMapDraft: "propose",
  // A catalogue tool with an external side effect: an OAuth action is not a read, so each concrete call needs approval.
  nango_trigger: "external_effect",
  // The two live writes: untyped/default runs only, never in a catalogue ceiling (D10).
  updateDraftField: "live_write",
  patchLayoutDraft: "live_write",
  publish: "publish_send",
};

/** What each orchestrate tool may do without a person (SRV-EX-08), derived from the effect class. */
export type AgentToolGuard = "auto" | "human_approval" | "denied";

export function agentToolGuardForEffect(effect: AgentToolEffectClass): AgentToolGuard {
  switch (effect) {
    case "read":
    case "propose":
      return "auto";
    case "external_effect":
    case "live_write":
      return "human_approval";
    case "publish_send":
      return "denied";
  }
}

export const AGENT_TOOL_GUARDS: Record<string, AgentToolGuard> = Object.fromEntries(
  Object.entries(AGENT_TOOL_EFFECTS).map(([tool, effect]) => [
    tool,
    agentToolGuardForEffect(effect),
  ]),
);

/** The effect class of a tool; null for an unknown tool (callers fail closed). */
export function agentToolEffect(tool: string): AgentToolEffectClass | null {
  return AGENT_TOOL_EFFECTS[tool] ?? null;
}

/** The guard of a tool; an unknown tool is denied rather than implicitly auto. */
export function agentToolGuard(tool: string): AgentToolGuard {
  const effect = agentToolEffect(tool);
  return effect ? agentToolGuardForEffect(effect) : "denied";
}

/** The tools a person must decide about before concrete calls may run: effects, not proposals. */
export const APPROVAL_GUARDED_TOOLS: readonly string[] = Object.entries(AGENT_TOOL_EFFECTS)
  .filter(([, effect]) => effect === "external_effect" || effect === "live_write")
  .map(([tool]) => tool);

/** The tools a run may call without a per-call decision: reads and proposals. */
export const AUTO_GUARDED_TOOLS: readonly string[] = Object.entries(AGENT_TOOL_EFFECTS)
  .filter(([, effect]) => effect === "read" || effect === "propose")
  .map(([tool]) => tool);
