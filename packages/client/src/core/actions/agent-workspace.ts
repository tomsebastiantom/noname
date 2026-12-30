import { PERMISSIONS } from "@noname/auth";
import type {
  AgentApprovalDecisionInput,
  AgentAuthoritySummaryDto,
  AgentReviewQueueEntry,
} from "@noname/contracts";
import { agentPageAddressSchema } from "@noname/contracts";
import { getByPath } from "@json-render/core";
import {
  applyAgentDraft,
  applyAgentRunDrafts,
  approveAgentDraft,
  createAgentTask,
  decideAgentApprovalRequest,
  fetchAgentApprovalRequests,
  fetchAgentAuthority,
  fetchAgentReviewQueue,
  fetchAgentReviewQueueCounts,
  fetchAgentRunReview,
  fetchAgentTaskById,
  fetchRegisteredAgents,
  type RegisteredAgent,
  rejectAgentDraft,
  publishAgentPage as requestAgentPagePublish,
  requestAgentRunReview,
} from "../../auth/agents";
import { fetchLlmComposerEligibility } from "../../auth/llm-settings";
import { readSessionSnapshot } from "../../auth/session-snapshot";
import type { AgentStartBlockCode } from "../../components/agents/agent-start-block";
import { resolvePageAddress } from "../../data/page-address";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
} from "./action-pager";
import type { CatalogActionHandler, CatalogSetState } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function sessionPermissions(): Promise<Set<string>> {
  try {
    const session = await readSessionSnapshot();
    return new Set(session.permissions ?? []);
  } catch {
    // A session read failure is not a denial: it only means we cannot prove store-wide agent management,
    // so a non-owned agent is treated as not runnable and the UI explains the ownership rule.
    return new Set();
  }
}

type ResolvedStart = {
  authority: AgentAuthoritySummaryDto | null;
  agent: RegisteredAgent | null;
  blockCode: AgentStartBlockCode;
  serverReason: string | null;
  error: string | null;
};

function isForbidden(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 403
  );
}

type RegistryPage = Awaited<ReturnType<typeof fetchRegisteredAgents>>;

/**
 * Find this agent type across the registry pages: an owned agent wins wherever it is in the list, and the first
 * candidate is kept for the `agent:manage` case. The registry is cursor-paged; a runnable site_builder beyond the
 * first page must not be reported as "no agent". The loop is bounded so a huge registry cannot pin the dashboard.
 */
async function findAgentCandidates(
  agentType: string,
  userId: string,
  firstPage: RegistryPage,
): Promise<{ first: RegisteredAgent | null; owned: RegisteredAgent | null }> {
  let first: RegisteredAgent | null = null;
  let owned: RegisteredAgent | null = null;
  let page = firstPage;
  for (let pages = 0; pages < 10; pages += 1) {
    for (const candidate of page.items) {
      if (candidate.agentType !== agentType) continue;
      first ??= candidate;
      if (candidate.ownerUserId === userId) {
        owned = candidate;
        break;
      }
    }
    if (owned || !page.nextCursor) break;
    page = await fetchRegisteredAgents(100, page.nextCursor);
  }
  return { first, owned };
}

/**
 * Resolve the one start question both the dashboard launcher and the composer ask.
 *
 * `GET /authority` answers whether the actor can propose with the catalogue type; the run route additionally
 * needs a registered agent of that type and either ownership or `agent:manage`. Both rules are the server's, so
 * the UI only projects them into a disabled explanation — it never widens what the start request can do.
 */
async function resolveAgentStart(agentType: string): Promise<ResolvedStart> {
  let authority: AgentAuthoritySummaryDto;
  try {
    authority = await fetchAgentAuthority(agentType);
  } catch (error) {
    return {
      authority: null,
      agent: null,
      blockCode: "authority_error",
      serverReason: null,
      error: message(error),
    };
  }
  const startReason = authority.cannot.find((entry) => entry.kind === "start")?.reason ?? null;
  let blockCode: AgentStartBlockCode = "none";
  let serverReason: string | null = null;
  let agent: RegisteredAgent | null = null;

  if (authority.allowedTools.length === 0) {
    blockCode = "no_authority";
    serverReason = startReason;
  } else if (!authority.canPropose) {
    blockCode = "no_proposal";
    serverReason = startReason;
  } else if (startReason) {
    blockCode = "server_reason";
    serverReason = startReason;
  }

  // A viewer who cannot propose has no start path to resolve; do not make a registry read (which requires
  // content:draft_write) turn a legitimate reviewer into an authority error. Only a potentially startable actor
  // needs the runnable agent.
  if (blockCode !== "none") {
    return { authority, agent: null, blockCode, serverReason, error: null };
  }

  let firstPage: RegistryPage;
  try {
    firstPage = await fetchRegisteredAgents(100);
  } catch (error) {
    if (isForbidden(error)) {
      return {
        authority,
        agent: null,
        blockCode: "registry_forbidden",
        serverReason: null,
        error: null,
      };
    }
    return {
      authority,
      agent: null,
      blockCode: "registry_error",
      serverReason: null,
      error: message(error),
    };
  }

  try {
    const { first, owned } = await findAgentCandidates(
      agentType,
      authority.actor.userId,
      firstPage,
    );
    if (owned) {
      agent = owned;
    } else if (first) {
      const permissions = await sessionPermissions();
      if (permissions.has(PERMISSIONS.AGENT_MANAGE)) {
        agent = first;
      } else if (blockCode === "none") {
        blockCode = "not_owned";
      }
    } else if (blockCode === "none") {
      blockCode = "no_agent";
    }
  } catch (error) {
    if (isForbidden(error)) {
      return {
        authority,
        agent: null,
        blockCode: "registry_forbidden",
        serverReason: null,
        error: null,
      };
    }
    return {
      authority,
      agent: null,
      blockCode: "registry_error",
      serverReason: null,
      error: message(error),
    };
  }

  return { authority, agent, blockCode, serverReason, error: null };
}

async function loadRunWorkspaceState(
  setState: CatalogSetState,
  runId: string,
  state: Record<string, unknown>,
): Promise<void> {
  if (!runId) {
    setState(ADMIN_STATE.agentRun.error, "A run id is required.");
    return;
  }
  // Handler snapshots are nested (`{ admin: { agentRun: { runId } } }`); read the same
  // JSON-pointer path the renderer uses instead of a flat key that is always undefined.
  if (getByPath(state, ADMIN_STATE.agentRun.runId) !== runId) {
    setState(ADMIN_STATE.agentRun.runId, runId);
    setState(ADMIN_STATE.agentRun.task, null);
    setState(ADMIN_STATE.agentRun.approvals, []);
    setState(ADMIN_STATE.agentRun.review, null);
  }
  setState(ADMIN_STATE.agentRun.loading, true);
  setState(ADMIN_STATE.agentRun.error, null);
  try {
    const [taskResult, approvalsResult, reviewResult] = await Promise.allSettled([
      fetchAgentTaskById(runId),
      fetchAgentApprovalRequests(runId),
      fetchAgentRunReview(runId),
    ]);
    if (taskResult.status === "fulfilled") {
      setState(ADMIN_STATE.agentRun.task, taskResult.value);
      setState(ADMIN_STATE.agentRun.taskError, null);
    } else {
      setState(ADMIN_STATE.agentRun.taskError, message(taskResult.reason));
    }
    if (approvalsResult.status === "fulfilled") {
      setState(ADMIN_STATE.agentRun.approvals, approvalsResult.value);
      setState(ADMIN_STATE.agentRun.approvalsError, null);
    } else {
      setState(ADMIN_STATE.agentRun.approvalsError, message(approvalsResult.reason));
    }
    if (reviewResult.status === "fulfilled") {
      setState(ADMIN_STATE.agentRun.review, reviewResult.value);
      setState(ADMIN_STATE.agentRun.reviewError, null);
    } else {
      setState(ADMIN_STATE.agentRun.reviewError, message(reviewResult.reason));
    }
    if (
      taskResult.status === "rejected" &&
      approvalsResult.status === "rejected" &&
      reviewResult.status === "rejected"
    ) {
      setState(ADMIN_STATE.agentRun.error, message(taskResult.reason));
    }
  } finally {
    setState(ADMIN_STATE.agentRun.loading, false);
  }
}

type ReviewQueueQuery = Record<string, never>;

const reviewQueuePager = new ActionPager<AgentReviewQueueEntry, ReviewQueueQuery>(
  async ({ cursor, limit, signal }) =>
    fetchAgentReviewQueue({
      ...(limit !== undefined ? { limit } : {}),
      cursor,
      ...(signal ? { signal } : {}),
    }),
  (state, setState) => {
    setState(ADMIN_STATE.agentReview.reviews, [...state.items]);
    setState(ADMIN_STATE.agentReview.nextCursor, state.nextCursor);
    setState(ADMIN_STATE.agentReview.pageCursors, pageCursors(state));
    setState(ADMIN_STATE.agentReview.loading, state.loading);
    setState(ADMIN_STATE.agentReview.error, state.error ? message(state.error) : null);
  },
);

/** Test-only reset of the module-scoped queue pager between action tests. */
export function resetAgentReviewQueuePagerForTests(): void {
  reviewQueuePager.reset();
}

async function loadReviewQueueCountsState(setState: CatalogSetState): Promise<void> {
  try {
    const counts = await fetchAgentReviewQueueCounts();
    setState(ADMIN_STATE.agentReview.counts, counts);
  } catch (error) {
    // The top bar/landing count must not keep showing a stale pre-error value.
    setState(ADMIN_STATE.agentReview.counts, undefined);
    setState(ADMIN_STATE.agentReview.error, message(error));
    throw error;
  }
}

async function loadReviewQueueState(
  setState: CatalogSetState,
  mode: "restart" | "reload" = "restart",
): Promise<void> {
  const pager = reviewQueuePager.attach(setState, {});
  const page = mode === "restart" ? applyPagerQuery(pager, {}, "restart") : pager.reload();
  await page;
  await loadReviewQueueCountsState(setState);
}

async function refreshLoadedSurfaces(
  setState: CatalogSetState,
  state: Record<string, unknown>,
  runId?: string,
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if (runId) tasks.push(loadRunWorkspaceState(setState, runId, state));
  // Same nested-snapshot rule: the queue is loaded only when its shared state already exists.
  if (getByPath(state, ADMIN_STATE.agentReview.reviews) !== undefined) {
    tasks.push(loadReviewQueueState(setState, "reload").catch(() => undefined));
  }
  await Promise.all(tasks);
}

/**
 * Reconcile a write whose response was lost (D-028).
 *
 * A slow first apply/publish can outlive the edge's upstream budget: the browser sees a 502/503
 * `Upstream unavailable` or a transport error while the origin finishes the write and returns a
 * 409 to any blind retry. The routes are the truth: the review says whether the requested drafts
 * are applied; for a page, the route resolver says whether the planned layout owns the address in
 * its locale. Only a confirmed effect is treated as success, so a real failure (permission,
 * validation, drift, or someone else's route) is still reported.
 */
const RECONCILE_ATTEMPTS = 12;
const RECONCILE_DELAY_MS = 1_000;

function isAmbiguousWriteFailure(error: unknown): boolean {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  if (status === 502 || status === 503 || status === 504) return true;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (
    code === "origin_timeout" ||
    code === "origin_unavailable" ||
    code === "HTTP_502" ||
    code === "HTTP_503" ||
    code === "HTTP_504"
  ) {
    return true;
  }
  const text = error instanceof Error ? error.message : String(error);
  return /upstream unavailable|failed to fetch|networkerror|timed out|timeout/i.test(text);
}

function errorStatus(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "status" in error
    ? ((error as { status?: unknown }).status as number | undefined)
    : undefined;
}

async function draftsAreApplied(runId: string, draftIds: readonly string[]): Promise<boolean> {
  try {
    const review = await fetchAgentRunReview(runId);
    return draftIds.every((id) =>
      review.drafts.some((draft) => draft.id === id && draft.status === "applied"),
    );
  } catch {
    return false;
  }
}

async function waitUntilDraftsApplied(
  runId: string,
  draftIds: readonly string[],
): Promise<boolean> {
  for (let attempt = 0; attempt < RECONCILE_ATTEMPTS; attempt += 1) {
    if (await draftsAreApplied(runId, draftIds)) return true;
    if (attempt + 1 < RECONCILE_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, RECONCILE_DELAY_MS));
    }
  }
  return false;
}

async function pageIsLive(runId: string): Promise<boolean> {
  try {
    const [task, review] = await Promise.all([
      fetchAgentTaskById(runId),
      fetchAgentRunReview(runId),
    ]);
    const address = agentPageAddressSchema.safeParse(task.input?.pageAddress);
    const layout = review.drafts.find((draft) => draft.kind === "layout");
    if (!address.success || !layout) return false;
    const route = await resolvePageAddress(address.data.path, address.data.locale);
    // The planned layout owns the address: a page created by another run (taken) is not this publish.
    return route !== null && (!layout.target || route.layoutRef === layout.target);
  } catch {
    return false;
  }
}

async function waitUntilPageLive(runId: string, attempts: number): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await pageIsLive(runId)) return true;
    if (attempt + 1 < attempts) {
      await new Promise((resolve) => setTimeout(resolve, RECONCILE_DELAY_MS));
    }
  }
  return false;
}

export const agentWorkspaceActions = {
  loadAgentLauncher: (async (_params, setState) => {
    setState(ADMIN_STATE.agentLaunch.loading, true);
    setState(ADMIN_STATE.agentLaunch.error, null);
    try {
      const start = await resolveAgentStart("site_builder");
      setState(ADMIN_STATE.agentLaunch.authority, start.authority);
      setState(ADMIN_STATE.agentLaunch.blockCode, start.blockCode);
      setState(ADMIN_STATE.agentLaunch.serverReason, start.serverReason);
      if (start.error) setState(ADMIN_STATE.agentLaunch.error, start.error);
    } catch (error) {
      setState(ADMIN_STATE.agentLaunch.error, message(error));
    } finally {
      setState(ADMIN_STATE.agentLaunch.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadAgentCreate: (async (params, setState) => {
    const { agentType } = (params ?? {}) as { agentType?: string };
    const resolvedType = agentType?.trim() ?? "";
    setState(ADMIN_STATE.agentCreate.loading, true);
    setState(ADMIN_STATE.agentCreate.error, null);
    setState(ADMIN_STATE.agentCreate.agentType, resolvedType);
    setState(ADMIN_STATE.agentCreate.startedRunId, null);
    setState(ADMIN_STATE.agentCreate.eligibility, null);
    setState(ADMIN_STATE.agentCreate.eligibilityError, null);
    // No purpose selected yet: the Create page shows its purpose chooser. Do not silently fall back
    // to the site builder (the old behaviour made Create look landing-page-only).
    if (!resolvedType) {
      setState(ADMIN_STATE.agentCreate.authority, null);
      setState(ADMIN_STATE.agentCreate.agent, null);
      setState(ADMIN_STATE.agentCreate.blockCode, null);
      setState(ADMIN_STATE.agentCreate.serverReason, null);
      setState(ADMIN_STATE.agentCreate.loading, false);
      return;
    }
    try {
      // Composer eligibility is actor-scoped and narrowed to the caller's own run scope: the same
      // `worker` channel and resolved agent type the run creation will use, never a wider view.
      const [start, eligibilityResult] = await Promise.all([
        resolveAgentStart(resolvedType),
        fetchLlmComposerEligibility({ agentType: resolvedType, channel: "worker" }).then(
          (eligibility) => ({ ok: true as const, eligibility }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ]);
      setState(ADMIN_STATE.agentCreate.authority, start.authority);
      setState(ADMIN_STATE.agentCreate.agent, start.agent);
      setState(ADMIN_STATE.agentCreate.blockCode, start.blockCode);
      setState(ADMIN_STATE.agentCreate.serverReason, start.serverReason);
      if (start.error) setState(ADMIN_STATE.agentCreate.error, start.error);
      if (eligibilityResult.ok) {
        setState(ADMIN_STATE.agentCreate.eligibility, eligibilityResult.eligibility);
      } else {
        setState(ADMIN_STATE.agentCreate.eligibilityError, message(eligibilityResult.error));
      }
    } catch (error) {
      setState(ADMIN_STATE.agentCreate.error, message(error));
    } finally {
      setState(ADMIN_STATE.agentCreate.loading, false);
    }
  }) satisfies CatalogActionHandler,

  startAgentRun: (async (params, setState) => {
    const { agentType, registeredAgentId, prompt, mode, pageAddress, model, credentialId } =
      (params ?? {}) as {
        agentType?: string;
        registeredAgentId?: string;
        prompt?: string;
        mode?: "drafts" | "review";
        pageAddress?: { path?: string; locale?: string };
        model?: { providerId?: string; modelId?: string };
        credentialId?: string;
      };
    if (!registeredAgentId) throw new Error("No runnable agent was selected.");
    if (!prompt?.trim()) throw new Error("A prompt is required.");
    void agentType;
    const confirmedPageAddress =
      typeof pageAddress?.path === "string" &&
      pageAddress.path.trim().length > 0 &&
      typeof pageAddress.locale === "string" &&
      pageAddress.locale.trim().length > 0
        ? { path: pageAddress.path.trim(), locale: pageAddress.locale.trim() }
        : undefined;
    // Structured selection (LLM RFC §6.4): the model is top-level; an explicit credential id is
    // sent only when the composer's BYOK picker chose one (platform keys are routed, never named).
    const selectedModel =
      typeof model?.providerId === "string" &&
      model.providerId.trim().length > 0 &&
      typeof model?.modelId === "string" &&
      model.modelId.trim().length > 0
        ? { providerId: model.providerId.trim(), modelId: model.modelId.trim() }
        : undefined;
    if (!selectedModel) throw new Error("Choose a model before starting the run.");
    const selectedCredentialId =
      typeof credentialId === "string" && credentialId.trim().length > 0
        ? credentialId.trim()
        : undefined;
    const task = await createAgentTask({
      type: "orchestrate",
      prompt: prompt.trim(),
      registeredAgentId,
      model: selectedModel,
      ...(selectedCredentialId ? { credentialId: selectedCredentialId } : {}),
      ...(confirmedPageAddress ? { input: { pageAddress: confirmedPageAddress } } : {}),
    });
    setState(ADMIN_STATE.agentCreate.startedRunId, task.id);
    setState(ADMIN_STATE.agentCreate.startedRequestReview, mode === "review");
  }) satisfies CatalogActionHandler,

  loadAgentRunWorkspace: (async (params, setState, state) => {
    const { runId } = (params ?? {}) as { runId?: string };
    await loadRunWorkspaceState(setState, runId?.trim() ?? "", state);
  }) satisfies CatalogActionHandler,

  decideAgentApprovalRequest: (async (params, setState, state) => {
    const { taskId, requestId, decisions, approveAll, rejectAll } = (params ?? {}) as {
      taskId?: string;
      requestId?: string;
      decisions?: AgentApprovalDecisionInput["decisions"];
      approveAll?: boolean;
      rejectAll?: boolean;
    };
    if (!taskId || !requestId) throw new Error("An approval request is required.");
    const input: AgentApprovalDecisionInput = decisions
      ? { decisions }
      : approveAll
        ? { approveAll: true }
        : rejectAll
          ? { rejectAll: true }
          : (() => {
              throw new Error("Send decisions, approveAll or rejectAll.");
            })();
    await decideAgentApprovalRequest(taskId, requestId, input);
    await refreshLoadedSurfaces(setState, state, taskId);
  }) satisfies CatalogActionHandler,

  loadAgentReviewQueue: (async (_params, setState) => {
    try {
      await loadReviewQueueState(setState, "restart");
    } catch {
      // The panel renders the stored error; do not reject the mount action.
    }
  }) satisfies CatalogActionHandler,

  nextAgentReviewQueuePage: (async (_params, setState) => {
    await nextPagerPage(reviewQueuePager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentReviewQueuePage: (async (_params, setState) => {
    await previousPagerPage(reviewQueuePager, setState);
  }) satisfies CatalogActionHandler,

  approveAgentDraft: (async (params, setState, state) => {
    const { draftId, runId } = (params ?? {}) as { draftId?: string; runId?: string };
    if (!draftId) throw new Error("A draft is required.");
    await approveAgentDraft(draftId);
    await refreshLoadedSurfaces(setState, state, runId);
  }) satisfies CatalogActionHandler,

  applyAgentDraft: (async (params, setState, state) => {
    const { draftId, runId } = (params ?? {}) as { draftId?: string; runId?: string };
    if (!draftId) throw new Error("A draft is required.");
    await applyAgentDraft(draftId);
    await refreshLoadedSurfaces(setState, state, runId);
  }) satisfies CatalogActionHandler,

  rejectAgentDraft: (async (params, setState, state) => {
    const { draftId, runId, reason } = (params ?? {}) as {
      draftId?: string;
      runId?: string;
      reason?: string;
    };
    if (!draftId) throw new Error("A draft is required.");
    await rejectAgentDraft(draftId, reason);
    await refreshLoadedSurfaces(setState, state, runId);
  }) satisfies CatalogActionHandler,

  /**
   * Request changes on a request: reject the selected open drafts with one note. Each rejection
   * keeps the note on the draft's audit record and is the existing review-gated write; no new
   * authority is introduced. Partial failures still reload the queue so the rows show what stuck.
   */
  requestAgentRunChanges: (async (params, setState, state) => {
    const { runId, draftIds, reason } = (params ?? {}) as {
      runId?: string;
      draftIds?: string[];
      reason?: string;
    };
    if (!runId) throw new Error("A run is required.");
    if (!draftIds || draftIds.length === 0) {
      throw new Error("Select at least one draft to request changes on.");
    }
    const note = reason?.trim();
    if (!note) throw new Error("Enter a note before requesting changes.");
    let failure: unknown = null;
    for (const draftId of [...new Set(draftIds)]) {
      try {
        await rejectAgentDraft(draftId, note);
      } catch (error) {
        if (failure === null) failure = error;
      }
    }
    await refreshLoadedSurfaces(setState, state, runId);
    if (failure) throw failure;
  }) satisfies CatalogActionHandler,

  applyAgentRunDrafts: (async (params, setState, state) => {
    const { runId, draftIds } = (params ?? {}) as { runId?: string; draftIds?: string[] };
    if (!runId) throw new Error("A run is required.");
    if (!draftIds || draftIds.length === 0) throw new Error("Select at least one draft to apply.");
    let result: Awaited<ReturnType<typeof applyAgentRunDrafts>>;
    try {
      result = await applyAgentRunDrafts(runId, draftIds);
    } catch (error) {
      // A timeout after the origin committed is success; confirm from the review before reporting.
      if (isAmbiguousWriteFailure(error) && (await waitUntilDraftsApplied(runId, draftIds))) {
        await refreshLoadedSurfaces(setState, state, runId);
        return;
      }
      throw error;
    }
    await refreshLoadedSurfaces(setState, state, runId);
    const failed = result.results.find((entry) => !entry.ok);
    if (failed) {
      // A retry after a lost response answers "already applied"; the review confirms whether that is the truth.
      if (await draftsAreApplied(runId, draftIds)) return;
      throw new Error(failed.error ?? "The draft could not be applied");
    }
  }) satisfies CatalogActionHandler,

  requestAgentRunReview: (async (params, setState, state) => {
    const { runId, draftIds, note } = (params ?? {}) as {
      runId?: string;
      draftIds?: string[];
      note?: string;
    };
    if (!runId) throw new Error("A run is required.");
    await requestAgentRunReview(runId, {
      ...(draftIds && draftIds.length > 0 ? { draftIds } : {}),
      ...(note?.trim() ? { note: note.trim() } : {}),
    });
    await refreshLoadedSurfaces(setState, state, runId);
  }) satisfies CatalogActionHandler,

  publishAgentPage: (async (params, setState, state) => {
    const { runId } = (params ?? {}) as { runId?: string };
    if (!runId) throw new Error("A run is required.");
    try {
      await requestAgentPagePublish(runId);
    } catch (error) {
      // A 409 "route already exists" or a timeout can both follow a publish that committed behind the
      // proxy's back; the route (matching this page's planned layout) is the confirmation.
      const ambiguous = isAmbiguousWriteFailure(error);
      const raceConflict = errorStatus(error) === 409;
      if (
        (ambiguous || raceConflict) &&
        (await waitUntilPageLive(runId, ambiguous ? RECONCILE_ATTEMPTS : 1))
      ) {
        await refreshLoadedSurfaces(setState, state, runId);
        return;
      }
      throw error;
    }
    await refreshLoadedSurfaces(setState, state, runId);
  }) satisfies CatalogActionHandler,
};
