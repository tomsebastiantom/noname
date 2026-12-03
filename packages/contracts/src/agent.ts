import { z } from "zod";

/**
 * AI agent tasks and registered agents (CON-01).
 *
 * A task is a proposal: status, the prompt, the model's output, and the audit records that say who created, approved or rejected it.
 * The domain holds `Date`s inside those records; the wire carries ISO strings.
 */
export const agentTaskAuditDtoSchema = z.object({
  // The same closed vocabulary as `ActorType` in `@noname/auth`, declared here because contracts must not import server identity.
  actorType: z.enum(["human", "agent", "machine"]),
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
    "generate_machine",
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
  nango_trigger: "auto",
  generateLayoutDraft: "human_approval",
  generateContentDraft: "human_approval",
  generateMachineDraft: "human_approval",
  updateDraftField: "human_approval",
  patchLayoutDraft: "human_approval",
  publish: "denied",
};

/** The tools a person must decide about before a run may use them. */
export const APPROVAL_GUARDED_TOOLS: readonly string[] = Object.entries(AGENT_TOOL_GUARDS)
  .filter(([, guard]) => guard === "human_approval")
  .map(([tool]) => tool);
