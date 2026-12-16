import { type AudienceDefinition, audienceRouteTable } from "@noname/contracts";
import {
  aiGenerationRouteTable,
  type GeneratedWorkflowDto,
  generateWorkflowRequestSchema,
} from "@noname/contracts/ai";
import {
  type WorkflowCapabilitiesDto,
  type WorkflowDocumentDto,
  type WorkflowDocumentsDto,
  type WorkflowRunsDto,
  type WorkflowRunViewDto,
  type WorkflowValidationDto,
  workflowPath,
  workflowRouteTable,
  workflowStartRunBodySchema,
  workflowValidateBodySchema,
} from "@noname/contracts/workflows";
import { ApiFailureError, apiFetchDataParsed } from "../../lib/api";
import type { AudienceOption } from "./model";

/**
 * The workflows API as the panel calls it.
 *
 * Every response is parsed by the contract's schema (`apiFetchDataParsed`), and every path comes from the contract's
 * route table (`workflowPath`) — no client module spells `/api/...` itself, which is what the path-literal ratchet
 * counts and what stops a server rename from becoming a runtime 404.
 *
 * `loadWorkflowRuns` calls the one route the server does not mount at this revision (`GET /api/workflows/runs`, a
 * declared handoff). Its failure is a typed 404 so the panel can say "this endpoint is not deployed" instead of
 * printing "HTTP 404" as if every run list were broken.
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

export function loadWorkflowDocuments(): Promise<WorkflowDocumentsDto> {
  return apiFetchDataParsed(
    workflowRouteTable.definitions.path,
    workflowRouteTable.definitions.response,
  );
}

/**
 * The audiences the picker offers, from the real audience list.
 *
 * A definition that is disabled or archived is returned too: the picker shows it as unavailable rather than hiding a
 * key a published workflow may already reference.
 */
export async function loadWorkflowAudiences(): Promise<AudienceOption[]> {
  const definitions = await apiFetchDataParsed<AudienceDefinition[]>(
    audienceRouteTable.list.path,
    audienceRouteTable.list.response,
  );
  return definitions.map((definition) => ({
    key: definition.key,
    status: definition.status,
    activeVersion: definition.activeVersion,
  }));
}

/**
 * Ask the publish gate (a query, not a write): the same validator `POST /api/workflows/definitions/:id/publish`
 * runs on the stored document. An invalid document is a 200 with `valid: false` and the issues.
 */
export function validateWorkflowDraft(
  document: Record<string, unknown>,
  driver?: "inline" | "durable",
): Promise<WorkflowValidationDto> {
  const body = workflowValidateBodySchema.parse({
    document,
    ...(driver ? { driver } : {}),
  });
  return apiFetchDataParsed(
    workflowRouteTable.validate.path,
    workflowRouteTable.validate.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify(body) },
  );
}

/** Create the next draft version. The service validates the document with the same gate. */
export function createWorkflowDraft(
  document: Record<string, unknown>,
): Promise<WorkflowDocumentDto> {
  return apiFetchDataParsed(
    workflowRouteTable.createDefinition.path,
    workflowRouteTable.createDefinition.response,
    {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ document }),
    },
  );
}

/** Publish a stored draft version; the server re-validates the pinned document. */
export function publishWorkflowDocument(id: string): Promise<WorkflowDocumentDto> {
  return apiFetchDataParsed(
    workflowPath(workflowRouteTable.publishDefinition, { id }),
    workflowRouteTable.publishDefinition.response,
    { method: "POST" },
  );
}

export interface RunListQuery {
  name?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

/**
 * The run list (declared handoff — `GET /api/workflows/runs` in the contract, not mounted at `13b0ca44`).
 *
 * `limit` defaults to 50 on the server; the panel passes it explicitly so "showing 50 of N" is honest.
 */
export function loadWorkflowRuns(query: RunListQuery = {}): Promise<WorkflowRunsDto> {
  const params = new URLSearchParams();
  if (query.name) params.set("name", query.name);
  if (query.status) params.set("status", query.status);
  if (query.limit) params.set("limit", String(query.limit));
  if (query.offset) params.set("offset", String(query.offset));
  const search = params.toString();
  return apiFetchDataParsed(
    `${workflowRouteTable.runs.path}${search ? `?${search}` : ""}`,
    workflowRouteTable.runs.response,
  );
}

/**
 * Start a published workflow. The server authorises a run as a **write** (a `send` step calls the comms gate), so this
 * is the same permission as authoring, not a read.
 */
export function startWorkflowRun(
  name: string,
  input?: Record<string, unknown>,
  driver?: "inline" | "durable",
): Promise<WorkflowRunViewDto> {
  const body = workflowStartRunBodySchema.parse({
    name,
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
 * and saves through the ordinary definitions route.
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
