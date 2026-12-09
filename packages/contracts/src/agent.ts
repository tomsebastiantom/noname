import { z } from "zod";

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

export const agentTaskDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  type: z.enum([
    "generate_layout",
    "generate_content",
    "generate_aggregate_type",
    "analyze_analytics",
    "orchestrate",
  ]),
  status: z.enum([
    "pending",
    "running",
    "awaiting_approval",
    "completed",
    "failed",
    "approved",
    "rejected",
  ]),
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

export const agentTasksDtoSchema = z.array(agentTaskDtoSchema);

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

export const registeredAgentsDtoSchema = z.array(registeredAgentDtoSchema);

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

export const AGENT_CATALOGUE: readonly AgentCatalogueEntry[] = [
  {
    type: "automation",
    label: "Automation agent",
    summary: "Turns a sentence into an aggregate definition, its templates and its audience rule.",
    draftKinds: ["aggregate_type", "template", "audience"],
    tools: ["generateAggregateTypeDraft", "generateContentDraft", "readDocument"],
  },
  {
    type: "site_builder",
    label: "Site builder agent",
    summary: "A landing page as a layout and content draft, per locale.",
    draftKinds: ["layout", "content"],
    tools: ["generateLayoutDraft", "generateContentDraft", "patchLayoutDraft"],
  },
  {
    type: "audience",
    label: "Audience agent",
    summary: "A validated audience rule for people who did (or did not) do something.",
    draftKinds: ["audience"],
    tools: ["readAnalytics"],
  },
  {
    type: "migration",
    label: "Migration agent",
    summary: "Maps an external site into page and content drafts plus a redirect list.",
    draftKinds: ["layout", "content"],
    tools: ["readDocument", "generateLayoutDraft", "generateContentDraft", "nango_trigger"],
  },
  {
    type: "localization",
    label: "Localization agent",
    summary: "Translated content drafts, with legal pages flagged for a human.",
    draftKinds: ["content"],
    tools: ["generateContentDraft", "readDocument"],
  },
  {
    type: "ops",
    label: "Ops agent",
    summary: "The follow-up loop: queued messages, escalation steps and the audience they target.",
    draftKinds: ["aggregate_type", "template", "audience"],
    tools: ["generateAggregateTypeDraft", "generateContentDraft"],
  },
  {
    type: "analyst",
    label: "Analyst agent",
    summary: "Read-only answers with queries and segments; it proposes no change.",
    draftKinds: [],
    tools: ["readAnalytics", "readDocument"],
  },
  {
    type: "inbox_reply",
    label: "Inbox/reply agent",
    summary: "A draft reply a person sends, written from an inbound message.",
    draftKinds: ["template"],
    tools: ["generateContentDraft"],
  },
];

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

export const agentDraftsDtoSchema = z.array(agentDraftDtoSchema);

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

export const agentKillSwitchesDtoSchema = z.object({
  switches: z.array(agentKillSwitchDtoSchema),
});

/** The agents API (mounted at `/api/agents`), as descriptors. */
/** One human decision about one tool on one run (SRV-EX-08). */
export const agentToolApprovalDtoSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  tool: z.string(),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().nullable(),
  actorId: z.string(),
  createdAt: z.coerce.date(),
});

export const agentToolApprovalsDtoSchema = z.object({
  approvals: z.array(agentToolApprovalDtoSchema),
});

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
});

export const agentRouteTable = {
  registry: {
    method: "GET",
    path: "/api/agents/registry",
    response: registeredAgentsDtoSchema,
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
  // A person's decision about one tool on one run (SRV-EX-08).
  toolApprovals: {
    method: "GET",
    path: "/api/agents/tasks/:id/tool-approvals",
    response: agentToolApprovalsDtoSchema,
  },
  recordToolApproval: {
    method: "PUT",
    path: "/api/agents/tasks/:id/tool-approvals",
    response: agentToolApprovalDtoSchema,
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
  tasks: { method: "GET", path: "/api/agents/tasks", response: agentTasksDtoSchema },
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
  drafts: { method: "GET", path: "/api/agents/drafts", response: agentDraftsDtoSchema },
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
    response: agentKillSwitchesDtoSchema,
  },
  setKillSwitch: {
    method: "PUT",
    path: "/api/agents/kill-switches",
    response: agentKillSwitchDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/**
 * What each orchestrate tool may do without a person (SRV-EX-08).
 *
 * Shared for the same reason the run vocabulary is: the executor gates with it and the admin renders a decision surface from it, and two copies would drift into a tool
 * that is gated in code and invisible in the console.
 */
export type AgentToolGuard = "auto" | "human_approval" | "denied";

export const AGENT_TOOL_GUARDS: Record<string, AgentToolGuard> = {
  readAnalytics: "auto",
  readDocument: "auto",
  listFolderDocuments: "auto",
  // A catalogue tool with an external side effect: an OAuth action is not a read, so it needs a decision per run.
  nango_trigger: "human_approval",
  generateLayoutDraft: "human_approval",
  generateContentDraft: "human_approval",
  generateAggregateTypeDraft: "human_approval",
  updateDraftField: "human_approval",
  patchLayoutDraft: "human_approval",
  publish: "denied",
};

/** The tools a person must decide about before a run may use them. */
export const APPROVAL_GUARDED_TOOLS: readonly string[] = Object.entries(AGENT_TOOL_GUARDS)
  .filter(([, guard]) => guard === "human_approval")
  .map(([tool]) => tool);
