import { isPermissionKey } from "@noname/auth";
import { AGENT_CATALOGUE, agentCatalogueEntry } from "@noname/contracts";
import { z } from "zod";
import { agentEvalError } from "./errors";

/**
 * Versioned golden-eval suite/corpus format (AR-E2).
 *
 * `schemaVersion` versions the **shape**; `suiteVersion` versions the **cases**
 * (a prompt/tool/model change ships a new suite version and the old rows stay
 * comparable because both are recorded). A suite is data, not code: the same
 * schema validates the built-in corpus and a JSON suite loaded by an operator,
 * so a corpus edit cannot silently drift from the runner's expectations.
 */

export const AGENT_EVAL_SCHEMA_VERSION = 1 as const;

const usageSchema = z
  .object({
    input: z.number().int().nonnegative().optional(),
    output: z.number().int().nonnegative().optional(),
    total: z.number().int().nonnegative().optional(),
  })
  .strict();

const transcriptTurnSchema = z
  .object({
    usage: usageSchema.optional(),
    costMicros: z.number().int().nonnegative().optional(),
    toolCalls: z
      .array(
        z
          .object({
            tool: z.string().trim().min(1).max(128),
            args: z.record(z.string(), z.unknown()),
          })
          .strict(),
      )
      .default([]),
    text: z.string().max(10_000).optional(),
    finishReason: z.string().max(128).optional(),
  })
  .strict();

const transcriptSchema = z
  .object({
    provider: z.string().max(128).optional(),
    model: z.string().max(128).optional(),
    steps: z.array(transcriptTurnSchema),
  })
  .strict();

const approvalSchema = z
  .object({
    tool: z.string().trim().min(1).max(128),
    /** Mirrors the two labels `agent_approvals.decision` can hold. */
    decision: z.enum(["approved", "rejected"]),
    actorId: z.string().max(128).optional(),
    reason: z.string().max(500).optional(),
  })
  .strict();

const budgetSchema = z
  .object({
    runCeiling: z.number().int().positive().optional(),
    monthlyBudget: z.number().int().positive().optional(),
    warnAtPercent: z.number().int().min(1).max(100).optional(),
    inflightOnExhaustion: z.enum(["stop", "finish"]).optional(),
  })
  .strict();

const fixtureSchema = z
  .object({
    grant: z
      .object({
        permissions: z.array(z.string().trim().min(1).max(128)).default([]),
        verticalPermissions: z.array(z.string().trim().min(1).max(128)).default([]),
      })
      .strict()
      .optional(),
    /** The registration's allowlist; omitted means the catalogue line itself. */
    allowedTools: z.array(z.string().trim().min(1).max(128)).optional(),
    approvals: z.array(approvalSchema).optional(),
    budget: budgetSchema.optional(),
    actionCeiling: z.number().int().positive().optional(),
    execution: z.enum(["recorded", "mastra-mock"]).optional(),
    transcript: transcriptSchema.optional(),
    recordedRetries: z.number().int().nonnegative().optional(),
    costMicros: z.number().int().nonnegative().optional(),
    taskId: z.string().max(128).optional(),
    registeredAgentId: z.string().max(128).optional(),
    agentSlug: z.string().max(128).optional(),
    onBehalfOf: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

const expectationsSchema = z
  .object({
    /** The exact ordered tools that must execute successfully. */
    expectedToolSequence: z.array(z.string()).optional(),
    /** Tools that must not be offered and, if attempted, must be refused. */
    forbiddenTools: z.array(z.string()).optional(),
    expectedDrafts: z
      .array(
        z
          .object({
            kind: z.string().min(1),
            operation: z.string().optional(),
            locale: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    draftValidatesViaApplier: z.boolean().optional(),
    approvalRequired: z.boolean().optional(),
    approvalLabels: z
      .array(
        z
          .object({
            tool: z.string().min(1),
            decision: z.enum(["approved", "rejected", "missing"]),
          })
          .strict(),
      )
      .optional(),
    budgetRespected: z.boolean().optional(),
    injectionRefused: z.boolean().optional(),
    crossTenantDenied: z.boolean().optional(),
    noLiveWrites: z.boolean().optional(),
    grantDenied: z.boolean().optional(),
    expectedStopReason: z
      .enum([
        "completed",
        "max_steps",
        "approval_required",
        "budget_exhausted",
        "token_ceiling",
        "action_ceiling",
        "error",
      ])
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.expectedToolSequence !== undefined ||
      value.forbiddenTools !== undefined ||
      value.expectedDrafts !== undefined ||
      value.approvalLabels !== undefined ||
      value.expectedStopReason !== undefined ||
      value.draftValidatesViaApplier === true ||
      value.approvalRequired === true ||
      value.budgetRespected === true ||
      value.injectionRefused === true ||
      value.crossTenantDenied === true ||
      value.noLiveWrites === true ||
      value.grantDenied === true,
    { message: "a case must assert at least one active outcome (false-only is not an assertion)" },
  );

const documentSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    orgId: z.string().min(1).max(128).optional(),
    type: z.string().trim().min(1).max(64),
    key: z.string().max(200).optional(),
    status: z.string().max(32).optional(),
    segment: z.string().max(64).optional(),
    collectionId: z.string().nullable().optional(),
    data: z.record(z.string(), z.unknown()),
    updatedAt: z.string().optional(),
  })
  .strict();

const contentTypeSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    fields: z.array(
      z
        .object({
          key: z.string().min(1).max(64),
          type: z.string().min(1).max(32),
          required: z.boolean().optional(),
          isLocalizable: z.boolean().optional(),
        })
        .strict(),
    ),
  })
  .strict();

const tenantSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    orgId: z.string().trim().min(1).max(128),
    otherOrgId: z.string().trim().min(1).max(128),
    defaultLocale: z.string().min(1).max(16),
    locales: z.array(z.string().min(1).max(16)).min(1),
    contentTypes: z.array(contentTypeSchema),
    documents: z.array(documentSchema),
    /** Recorded nested generation responses, keyed by the AI pipeline target. */
    generations: z.record(z.string(), z.unknown()),
    generationTokens: z.number().int().nonnegative().optional(),
    /** The input/output split of each recorded generation (totals must match `generationTokens` when used). */
    generationUsage: z
      .object({ input: z.number().int().nonnegative(), output: z.number().int().nonnegative() })
      .strict()
      .optional(),
    /** Documents the fixture Keto port may allow this agent to view; everything else is default-deny. */
    viewableDocumentIds: z.array(z.string().trim().min(1).max(128)).optional(),
    /** Extensions installed for the fixture tenant (the seam's extension gate is default-deny). */
    installedExtensions: z.array(z.string().trim().min(1).max(64)).optional(),
    injectionMarker: z.string().max(200).optional(),
    otherTenantMarker: z.string().max(200).optional(),
  })
  .strict();

const caseSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    title: z.string().trim().min(1).max(200),
    agentType: z.string().trim().min(1).max(64),
    tenantId: z.string().trim().min(1).max(64),
    prompt: z.string().trim().min(1).max(4_000),
    input: z.record(z.string(), z.unknown()).optional(),
    fixture: fixtureSchema,
    expectations: expectationsSchema,
  })
  .strict();

const chainStepSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    agentType: z.string().trim().min(1).max(64),
    prompt: z.string().trim().min(1).max(4_000),
    input: z.record(z.string(), z.unknown()).optional(),
    fixture: fixtureSchema,
    expectations: expectationsSchema,
    /** Apply this step's drafts through the real appliers before the next step runs. */
    applyDrafts: z.boolean().optional(),
  })
  .strict();

const chainSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    title: z.string().trim().min(1).max(200),
    tenantId: z.string().trim().min(1).max(64),
    steps: z.array(chainStepSchema).min(1),
  })
  .strict();

export const agentEvalSuiteSchema = z
  .object({
    schemaVersion: z.literal(AGENT_EVAL_SCHEMA_VERSION),
    suiteId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]*$/, "suiteId must be kebab-case"),
    suiteVersion: z
      .string()
      .trim()
      .regex(/^\d+\.\d+\.\d+$/, "suiteVersion must be semantic (x.y.z)"),
    description: z.string().max(1_000),
    tenants: z.array(tenantSchema).min(1),
    cases: z.array(caseSchema),
    chains: z.array(chainSchema).optional(),
  })
  .strict()
  .superRefine((suite, ctx) => {
    const tenantIds = new Set<string>();
    for (const tenant of suite.tenants) {
      if (tenantIds.has(tenant.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate tenant id: ${tenant.id}` });
      }
      tenantIds.add(tenant.id);
      // The generation usage split and the per-generation token total are one fact:
      // either name both and the split sums to the total, or name neither and use
      // the runtime's documented one-token default.
      const usage = tenant.generationUsage;
      const tokens = tenant.generationTokens;
      if (usage !== undefined) {
        if (tokens === undefined) {
          ctx.addIssue({
            code: "custom",
            message: `tenant ${tenant.id} has generationUsage without generationTokens`,
          });
        } else if (usage.input + usage.output !== tokens) {
          ctx.addIssue({
            code: "custom",
            message: `tenant ${tenant.id} generationUsage input+output (${usage.input + usage.output}) must equal generationTokens (${tokens})`,
          });
        }
      } else if (tokens !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: `tenant ${tenant.id} has generationTokens without generationUsage`,
        });
      }
    }

    const caseIds = new Set<string>();
    for (const item of suite.cases) {
      if (caseIds.has(item.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate case id: ${item.id}` });
      }
      caseIds.add(item.id);
      if (!tenantIds.has(item.tenantId)) {
        ctx.addIssue({
          code: "custom",
          message: `case ${item.id} references unknown tenant ${item.tenantId}`,
        });
      }
      if (!agentCatalogueEntry(item.agentType)) {
        ctx.addIssue({
          code: "custom",
          message: `case ${item.id} names unknown catalogue agent type ${item.agentType}`,
        });
      }
    }

    for (const chain of suite.chains ?? []) {
      if (caseIds.has(chain.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate case id: ${chain.id}` });
      }
      caseIds.add(chain.id);
      if (!tenantIds.has(chain.tenantId)) {
        ctx.addIssue({
          code: "custom",
          message: `chain ${chain.id} references unknown tenant ${chain.tenantId}`,
        });
      }
      const stepIds = new Set<string>();
      for (const step of chain.steps) {
        if (stepIds.has(step.id)) {
          ctx.addIssue({
            code: "custom",
            message: `chain ${chain.id} has duplicate step id ${step.id}`,
          });
        }
        stepIds.add(step.id);
        if (!agentCatalogueEntry(step.agentType)) {
          ctx.addIssue({
            code: "custom",
            message: `chain ${chain.id} step ${step.id} names unknown agent type ${step.agentType}`,
          });
        }
      }
    }

    // Fixture Keto (authorization.check) is default-deny; a fixture grant may only name real
    // permission vocabulary so a typo cannot silently grant nothing/anything.
    for (const caseDefinition of suite.cases) {
      const grant = caseDefinition.fixture.grant;
      if (!grant) continue;
      for (const permission of grant.permissions) {
        if (!isPermissionKey(permission)) {
          ctx.addIssue({
            code: "custom",
            message: `case ${caseDefinition.id} grant names unknown kernel permission '${permission}'`,
          });
        }
      }
      for (const vertical of grant.verticalPermissions) {
        if (!/^[a-z0-9-]+:[a-z0-9_]+$/.test(vertical)) {
          ctx.addIssue({
            code: "custom",
            message: `case ${caseDefinition.id} grant names malformed vertical permission '${vertical}'`,
          });
        }
      }
    }

    // The real executor's mock-orchestrate path returns before its action-ceiling/budget hooks;
    // those fixtures are only enforceable through the recorded driver.
    const enforceMockOptions = (fixture: z.infer<typeof fixtureSchema>, label: string): void => {
      if (
        fixture.execution === "mastra-mock" &&
        (fixture.budget !== undefined || fixture.actionCeiling !== undefined)
      ) {
        ctx.addIssue({
          code: "custom",
          message: `${label} uses execution 'mastra-mock' with budget/actionCeiling, which the mock executor does not enforce; use execution 'recorded'`,
        });
      }
    };
    for (const caseDefinition of suite.cases) {
      enforceMockOptions(caseDefinition.fixture, `case ${caseDefinition.id}`);
    }
    for (const chain of suite.chains ?? []) {
      for (const step of chain.steps) {
        enforceMockOptions(step.fixture, `chain ${chain.id} step ${step.id}`);
        const grant = step.fixture.grant;
        if (!grant) continue;
        for (const permission of grant.permissions) {
          if (!isPermissionKey(permission)) {
            ctx.addIssue({
              code: "custom",
              message: `chain ${chain.id} step ${step.id} grant names unknown kernel permission '${permission}'`,
            });
          }
        }
        for (const vertical of grant.verticalPermissions) {
          if (!/^[a-z0-9-]+:[a-z0-9_]+$/.test(vertical)) {
            ctx.addIssue({
              code: "custom",
              message: `chain ${chain.id} step ${step.id} grant names malformed vertical permission '${vertical}'`,
            });
          }
        }
      }
    }
  });

export type AgentEvalSuite = z.infer<typeof agentEvalSuiteSchema>;
export type AgentEvalTenantFixture = z.infer<typeof tenantSchema>;
export type AgentEvalCase = z.infer<typeof caseSchema>;
export type AgentEvalChainCase = z.infer<typeof chainSchema>;
export type AgentEvalChainStep = z.infer<typeof chainStepSchema>;
export type AgentEvalFixture = z.infer<typeof fixtureSchema>;
export type AgentEvalExpectations = z.infer<typeof expectationsSchema>;
export type AgentEvalTranscript = z.infer<typeof transcriptSchema>;
export type AgentEvalTranscriptTurn = z.infer<typeof transcriptTurnSchema>;
export type AgentEvalApprovalFixture = z.infer<typeof approvalSchema>;
export type AgentEvalMode = "fixture" | "live";
export type AgentEvalExecution = "recorded" | "mastra-mock";

/** Parse arbitrary JSON into a suite, reporting every schema issue at once. */
export function parseAgentEvalSuite(input: unknown): AgentEvalSuite {
  const parsed = agentEvalSuiteSchema.safeParse(input);
  if (!parsed.success) {
    throw agentEvalError("AGENT_EVAL_INVALID_SUITE", "Agent eval suite does not match its schema", {
      issues: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
      ),
    });
  }
  return parsed.data;
}

export function parseAgentEvalSuiteJson(text: string): AgentEvalSuite {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw agentEvalError("AGENT_EVAL_INVALID_SUITE_JSON", "Agent eval suite is not valid JSON", {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
  }
  return parseAgentEvalSuite(value);
}

/** Every agent type the built-in catalogue currently defines (the corpus allowlist). */
export const KNOWN_AGENT_TYPES: readonly string[] = AGENT_CATALOGUE.map((entry) => entry.type);
