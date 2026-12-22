import { type AudienceDefinitionSummary, audienceRouteTable } from "@noname/contracts";
import {
  aiGenerationRouteTable,
  type GeneratedWorkflowDto,
  generateWorkflowRequestSchema,
} from "@noname/contracts/ai";
import {
  type WorkflowCapabilitiesDto,
  type WorkflowDto,
  type WorkflowListPageDto,
  type WorkflowRetireResultDto,
  type WorkflowRunsDto,
  type WorkflowRunViewDto,
  type WorkflowTokenListPageDto,
  type WorkflowValidationDto,
  workflowPath,
  workflowRouteTable,
  workflowStartRunBodySchema,
  workflowValidateBodySchema,
} from "@noname/contracts/workflows";
import { ApiFailureError, apiFetchDataParsed } from "../../lib/api";
import { buildPageUrl } from "../../lib/pagination";
import type { AudienceOption } from "./model";

/**
 * The workflows API as the panel calls it.
 *
 * Every response is parsed by the contract's schema (`apiFetchDataParsed`), and every path comes from the contract's
 * route table (`workflowPath`) — no client module spells `/api/...` itself, which is what the path-literal ratchet
 * counts and what stops a server rename from becoming a runtime 404.
 *
 * Identity is the immutable workflow id (identity Option A): every write addresses `/api/workflows/:workflowId`, the
 * display name is only a label inside the document, and the version row is picked by the server's save rule (S1: one
 * editable working draft, publish freezes a numbered version).
 */

const jsonHeaders = { "Content-Type": "application/json" };

/** True when the failure is "the route is not mounted", not "the request was wrong". */
export function isMissingRoute(error: unknown): boolean {
  return error instanceof ApiFailureError && error.status === 404;
}

export function loadWorkflowCapabilities(): Promise<WorkflowCapabilitiesDto> {
  return apiFetchDataParsed(
    workflowRouteTable.capabilities.path,
    workflowRouteTable.capabilities.response,
  );
}

export interface WorkflowListQuery {
  limit?: number;
  cursor?: string | null;
}

/**
 * One cursor page of the tenant's workflows, each with its versions newest first. The first page
 * omits `cursor`; later pages pass the server's opaque `nextCursor` verbatim.
 */
export function loadWorkflows(
  query: WorkflowListQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowListPageDto> {
  const url = buildPageUrl(
    workflowRouteTable.workflows.path,
    { limit: query.limit, cursor: query.cursor },
    {},
  );
  return apiFetchDataParsed(
    url,
    workflowRouteTable.workflows.response,
    options.signal ? { signal: options.signal } : {},
  );
}

export interface WorkflowTokenListQuery {
  limit?: number;
  cursor?: string | null;
}

/** One cursor page of the tenant's workflow-token summaries (never the credentials themselves). */
export function loadWorkflowTokens(
  query: WorkflowTokenListQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowTokenListPageDto> {
  const url = buildPageUrl(
    workflowRouteTable.tokens.path,
    { limit: query.limit, cursor: query.cursor },
    {},
  );
  return apiFetchDataParsed(
    url,
    workflowRouteTable.tokens.response,
    options.signal ? { signal: options.signal } : {},
  );
}

export function loadWorkflow(workflowId: string): Promise<WorkflowDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.workflow, { workflowId }),
    workflowRouteTable.workflow.response,
  );
}

/** Create a workflow with its first working draft. A repeated display name is legal and gets a new id. */
export function createWorkflow(document: Record<string, unknown>): Promise<WorkflowDto> {
  return apiFetchDataParsed(
    workflowRouteTable.createWorkflow.path,
    workflowRouteTable.createWorkflow.response,
    {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ document }),
    },
  );
}

/** S1: save the one working draft in place — no version is allocated, the live version stays untouched. */
export function saveWorkflowDraft(
  workflowId: string,
  document: Record<string, unknown>,
): Promise<WorkflowDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.saveWorkflowDraft, { workflowId }),
    workflowRouteTable.saveWorkflowDraft.response,
    { method: "PUT", headers: jsonHeaders, body: JSON.stringify({ document }) },
  );
}

/** Publish the working draft: freeze it as the next numbered version and make it live. */
export function publishWorkflow(workflowId: string): Promise<WorkflowDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.publishWorkflow, { workflowId }),
    workflowRouteTable.publishWorkflow.response,
    { method: "POST" },
  );
}

/** Retire one published version of a workflow; the answer carries the blast radius. */
export function retireWorkflowVersion(
  workflowId: string,
  versionId: string,
): Promise<WorkflowRetireResultDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.retireDefinition, { workflowId, versionId }),
    workflowRouteTable.retireDefinition.response,
    { method: "POST" },
  );
}

/**
 * The audiences the picker offers, from the real audience list.
 *
 * A definition that is disabled or archived is returned too: the picker shows it as unavailable rather than hiding a
 * key a published workflow may already reference.
 */
export async function loadWorkflowAudiences(): Promise<AudienceOption[]> {
  const definitions: AudienceDefinitionSummary[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: AudienceDefinitionSummary[]; nextCursor: string | null } =
      await apiFetchDataParsed(
        buildPageUrl(audienceRouteTable.list.path, {
          limit: 200,
          ...(cursor !== null ? { cursor } : {}),
        }),
        audienceRouteTable.list.response,
      );
    definitions.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return definitions.map((definition) => ({
    key: definition.key,
    status: definition.status,
    activeVersion: definition.activeVersion,
  }));
}

/**
 * Ask the publish gate (a query, not a write): the same validator a publish runs on the stored document. An invalid
 * document is a 200 with `valid: false` and the issues.
 */
export function validateWorkflowDraft(
  document: Record<string, unknown>,
  options: { driver?: "inline" | "durable"; workflowId?: string } = {},
): Promise<WorkflowValidationDto> {
  const body = workflowValidateBodySchema.parse({
    document,
    ...(options.driver ? { driver: options.driver } : {}),
    ...(options.workflowId ? { workflowId: options.workflowId } : {}),
  });
  return apiFetchDataParsed(
    workflowRouteTable.validate.path,
    workflowRouteTable.validate.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify(body) },
  );
}

export interface RunListQuery {
  workflowId?: string;
  status?: string;
  limit?: number;
  cursor?: string | null;
}

/**
 * The run list: one standard cursor page, built and parsed through the shared pagination helpers.
 * `limit` defaults to 50 on the server; the panel passes it explicitly. The first page omits
 * `cursor`, and later pages carry the server's opaque `nextCursor` verbatim.
 */
export function loadWorkflowRuns(
  query: RunListQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowRunsDto> {
  const url = buildPageUrl(
    workflowRouteTable.runs.path,
    { limit: query.limit, cursor: query.cursor },
    { workflowId: query.workflowId, status: query.status },
  );
  return apiFetchDataParsed(
    url,
    workflowRouteTable.runs.response,
    options.signal ? { signal: options.signal } : {},
  );
}

/**
 * Start a published workflow by its id (never by display name). The server authorises a run as a **write** (a `send`
 * step calls the comms gate), so this is the same permission as authoring, not a read.
 */
export function startWorkflowRun(
  workflowId: string,
  input?: Record<string, unknown>,
  driver?: "inline" | "durable",
): Promise<WorkflowRunViewDto> {
  const body = workflowStartRunBodySchema.parse({
    workflowId,
    ...(input ? { input } : {}),
    ...(driver ? { driver } : {}),
  });
  return apiFetchDataParsed(
    workflowRouteTable.startRun.path,
    workflowRouteTable.startRun.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify(body) },
  );
}

export function loadWorkflowRun(id: string): Promise<WorkflowRunViewDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.run, { id }),
    workflowRouteTable.run.response,
  );
}

export function resumeWorkflowRun(id: string): Promise<WorkflowRunViewDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.resumeRun, { id }),
    workflowRouteTable.resumeRun.response,
    { method: "POST" },
  );
}

export function cancelWorkflowRun(id: string): Promise<WorkflowRunViewDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.cancelRun, { id }),
    workflowRouteTable.cancelRun.response,
    { method: "POST" },
  );
}

/**
 * Ask the server for a workflow-document proposal (DECISION-WORKFLOW-AUTHORING-UX D7). The response is contract-
 * parsed like every other wire read; nothing is saved here — the operator applies the proposal to the editor draft
 * and saves through the ordinary save-draft route.
 */
export function generateWorkflowDraft(
  prompt: string,
  base?: Record<string, unknown>,
): Promise<GeneratedWorkflowDto> {
  const body = generateWorkflowRequestSchema.parse({ prompt, ...(base ? { base } : {}) });
  return apiFetchDataParsed(
    aiGenerationRouteTable.generateWorkflow.path,
    aiGenerationRouteTable.generateWorkflow.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify(body) },
  );
}
