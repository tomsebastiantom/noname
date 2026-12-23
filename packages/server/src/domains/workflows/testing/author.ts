import { DomainError } from "../../../kernel/errors/domain-error";
import type { WorkflowActor } from "../lifecycle";
import type {
  WorkflowDocumentRow,
  WorkflowDocumentSource,
  WorkflowRunRow,
  WorkflowRunStore,
} from "../ports";
import type {
  StartRunInput,
  WorkflowOperation,
  WorkflowRunView,
  WorkflowService,
} from "../service";
import { createWorkflowService, type WorkflowServiceDeps } from "../service";

/**
 * Test-only authoring helpers (never imported by production code).
 *
 * The production API is workflow-id based: a workflow is created once, its one working draft is saved in place (S1),
 * and Publish freezes it. Tests that used the old "every save is a new version by name" calls go through these narrow
 * helpers so a fixture can still say "author this document and publish it" without re-implementing the two-step flow at
 * every call site. Looking a workflow up by its display name is a convenience **only here**, where each fixture owns
 * its tenant; production never does it.
 */

type AuthoringService = Pick<
  WorkflowService,
  "createWorkflow" | "createGeneratedWorkflow" | "publish"
>;

export async function authorDraft(
  service: AuthoringService,
  orgId: string,
  actor: WorkflowActor,
  document: unknown,
  options: { source?: WorkflowDocumentSource } = {},
): Promise<WorkflowOperation<WorkflowDocumentRow>> {
  const created = options.source
    ? await service.createGeneratedWorkflow(orgId, actor, document, options.source)
    : await service.createWorkflow(orgId, actor, document);
  if (!created.ok) return created;
  const draft = created.value.versions.find((version) => version.status === "draft");
  if (!draft)
    throw new DomainError(
      "authorDraft: the created workflow has no working draft",
      "TEST_FIXTURE",
      500,
    );
  return { ok: true, value: draft };
}

/** Resolve the workflow label a legacy-shaped test uses, then start by id (the production rule). */
export async function startByName(
  service: Pick<WorkflowService, "listWorkflows" | "startRun">,
  orgId: string,
  actor: WorkflowActor,
  input: StartRunInput & { name?: string },
  permissions: Parameters<WorkflowService["startRun"]>[3] = [],
): Promise<WorkflowOperation<WorkflowRunView>> {
  const label = input.name ?? "";
  const workflows = await service.listWorkflows(orgId);
  const workflow = workflows.find((candidate) => candidate.name === label);
  if (!workflow) {
    return { ok: false, status: 404, error: `No workflow labelled "${label}"` };
  }
  const { name: _name, ...rest } = input;
  return service.startRun(orgId, actor, { ...rest, workflowId: workflow.id }, permissions);
}

/** The immutable workflow id for a display label, for test fixtures that refer to a callee by its label. */
export async function workflowIdFor(
  service: Pick<WorkflowService, "listWorkflows">,
  orgId: string,
  name: string,
): Promise<string> {
  const workflows = await service.listWorkflows(orgId);
  const workflow = workflows.find((candidate) => candidate.name === name);
  if (!workflow) {
    throw new DomainError(`workflowIdFor: no workflow labelled "${name}"`, "TEST_FIXTURE", 500);
  }
  return workflow.id;
}

/** The child run of a parent parked on `stepId`, for assertions. */
export async function linkedChildRun(
  store: WorkflowRunStore,
  orgId: string,
  parent: WorkflowRunRow,
): Promise<WorkflowRunRow | null> {
  // The reserved fact is read by the runner's own reader in the tests; this helper avoids re-encoding its shape.
  const all = parent.facts.__subWorkflow as Record<string, { childRunId?: string }> | undefined;
  const stepId = parent.currentStep;
  if (!all || !stepId) return null;
  const id = all[stepId]?.childRunId;
  return id ? store.getRun(orgId, id) : null;
}

/**
 * A test seam over the real service: fixture documents may still spell a callee by its **display label** and a start
 * by `name`, and this wrapper resolves those labels to the workflow ids the production API requires. It is the test
 * equivalent of the UI's workflow picker (the operator selects a workflow; the request carries its id). The service
 * underneath validates and executes exactly as production does; an unknown label becomes a placeholder id so the
 * "callee does not exist" path can still be exercised.
 */
export function createWorkflowTestService(deps: WorkflowServiceDeps): WorkflowService {
  const service = createWorkflowService(deps);
  const UNKNOWN = "ffffffff-ffff-4fff-8fff-ffffffffffff";

  async function byLabel(orgId: string, label: string): Promise<string | null> {
    const workflows = await service.listWorkflows(orgId);
    const matches = workflows.filter((workflow) => workflow.name === label);
    return matches[matches.length - 1]?.id ?? null;
  }

  async function withIds(orgId: string, document: unknown): Promise<unknown> {
    if (typeof document !== "object" || document === null) return document;
    const clone = structuredClone(document) as { steps?: unknown };
    if (!Array.isArray(clone.steps)) return clone;
    for (const raw of clone.steps) {
      if (typeof raw !== "object" || raw === null) continue;
      const step = raw as { kind?: unknown; params?: Record<string, unknown> };
      if (step.kind !== "workflow" || !step.params || typeof step.params !== "object") continue;
      if (typeof step.params.workflowId === "string") continue;
      if (typeof step.params.name !== "string") continue;
      const id = (await byLabel(orgId, step.params.name)) ?? UNKNOWN;
      const { name: _label, ...rest } = step.params;
      step.params = { ...rest, workflowId: id };
    }
    return clone;
  }

  return {
    ...service,
    async createWorkflow(orgId, actor, document) {
      return service.createWorkflow(orgId, actor, await withIds(orgId, document));
    },
    async createGeneratedWorkflow(orgId, actor, document, source) {
      return service.createGeneratedWorkflow(orgId, actor, await withIds(orgId, document), source);
    },
    async saveDraft(orgId, actor, workflowId, document) {
      return service.saveDraft(orgId, actor, workflowId, await withIds(orgId, document));
    },
    async saveGeneratedDraft(orgId, actor, workflowId, document, source) {
      return service.saveGeneratedDraft(
        orgId,
        actor,
        workflowId,
        await withIds(orgId, document),
        source,
      );
    },
    async startRun(orgId, actor, input, permissions) {
      const legacy = input as StartRunInput & { name?: string };
      if (legacy.workflowId) return service.startRun(orgId, actor, legacy, permissions);
      const id = legacy.name ? await byLabel(orgId, legacy.name) : null;
      if (!id)
        return { ok: false, status: 404, error: `No workflow labelled "${legacy.name ?? ""}"` };
      const { name: _name, ...rest } = legacy;
      return service.startRun(orgId, actor, { ...rest, workflowId: id }, permissions);
    },
  };
}
