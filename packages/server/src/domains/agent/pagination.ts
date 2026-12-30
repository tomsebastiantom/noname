import {
  type CursorCodec,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings and decoded-position validation for the agent collection pages.
 *
 * Tasks and drafts page `createdAt DESC, id DESC`; every position carries the store's exact
 * microsecond timestamp literal plus the row id so equal `created_at` values page by id instead
 * of being skipped. The permission scope (`ownerUserId`) is part of the fingerprint: a cursor
 * taken from another caller's scope is refused rather than widened or silently re-scoped.
 */
export type AgentListCursorPosition = readonly [at: string, id: string];

/** Registry pages order `slug ASC, id ASC`; `slug` is the natural business key, `id` the unique tie-break. */
export type AgentRegistryCursorPosition = readonly [slug: string, id: string];

/** Kill-switch pages order `scope ASC, createdAt ASC, id ASC`. */
export type AgentKillSwitchCursorPosition = readonly [scope: string, at: string, id: string];

export interface AgentListPageQuery {
  /** Effective limit after endpoint capping. */
  limit: number;
  position: AgentListCursorPosition | null;
}

export interface AgentRegistryPageQuery {
  limit: number;
  position: AgentRegistryCursorPosition | null;
}

export interface AgentKillSwitchPageQuery {
  limit: number;
  position: AgentKillSwitchCursorPosition | null;
}

/** Review-queue pages order `requestedAt DESC, id DESC`; the timestamp is the exact UTC literal. */
export type AgentReviewQueueCursorPosition = readonly [requestedAt: string, id: string];

export interface AgentReviewQueuePageQuery {
  limit: number;
  position: AgentReviewQueueCursorPosition | null;
}

export const AGENT_TASKS_CURSOR_KIND = "agents.tasks";
export const AGENT_DRAFTS_CURSOR_KIND = "agents.drafts";
export const AGENT_REGISTRY_CURSOR_KIND = "agents.registry";
export const AGENT_KILL_SWITCHES_CURSOR_KIND = "agents.kill-switches";
export const AGENT_REVIEW_QUEUE_CURSOR_KIND = "agents.reviews";
export const AGENT_LIST_SORT = "createdAt:desc,id:desc";
export const AGENT_REGISTRY_SORT = "slug:asc,id:asc";
export const AGENT_KILL_SWITCH_SORT = "scope:desc,createdAt:asc,id:asc";
export const AGENT_REVIEW_QUEUE_SORT = "requestedAt:desc,id:desc";

export interface AgentTaskListFilter {
  status?: string;
  type?: string;
  targetLayoutDocumentId?: string;
  ownerUserId?: string;
}

export function agentTasksFingerprint(filter: AgentTaskListFilter): string {
  return pageCursorFingerprint({
    filters: {
      status: filter.status ?? null,
      type: filter.type ?? null,
      targetLayoutDocumentId: filter.targetLayoutDocumentId ?? null,
      ownerUserId: filter.ownerUserId ?? null,
    },
    sort: AGENT_LIST_SORT,
  });
}

export interface AgentDraftListFilter {
  status?: string;
  kind?: string;
  taskId?: string;
  ownerUserId?: string;
}

export function agentDraftsFingerprint(filter: AgentDraftListFilter): string {
  return pageCursorFingerprint({
    filters: {
      status: filter.status ?? null,
      kind: filter.kind ?? null,
      taskId: filter.taskId ?? null,
      ownerUserId: filter.ownerUserId ?? null,
    },
    sort: AGENT_LIST_SORT,
  });
}

/** Registry pages bind the optional owner scope (`mine`) plus the sort. */
export function agentRegistryFingerprint(filter: { ownerUserId?: string } = {}): string {
  return pageCursorFingerprint({
    filters: { ownerUserId: filter.ownerUserId ?? null },
    sort: AGENT_REGISTRY_SORT,
  });
}

/** Kill switches have no filters; the sort is the only binding. */
export function agentKillSwitchesFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: AGENT_KILL_SWITCH_SORT });
}

/**
 * Review-queue pages bind the viewer plus the fixed newest-first sort. Visibility is re-evaluated
 * for the current caller on every page; the binding only prevents one viewer's position from being
 * replayed as another's.
 */
export function agentReviewQueueFingerprint(viewerUserId: string): string {
  return pageCursorFingerprint({
    filters: { viewerUserId },
    sort: AGENT_REVIEW_QUEUE_SORT,
  });
}

const TIMESTAMP_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate the decoded `[timestampLiteral, uuid]` position tuple owned by the agent lists. */
export function assertAgentListCursorPosition(raw: readonly unknown[]): AgentListCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !TIMESTAMP_CURSOR_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/** Validate the decoded `[slug, uuid]` position tuple owned by the registry list. */
export function assertAgentRegistryCursorPosition(
  raw: readonly unknown[],
): AgentRegistryCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/** Validate the decoded `[scope, timestampLiteral, uuid]` position tuple owned by the kill-switch list. */
export function assertAgentKillSwitchCursorPosition(
  raw: readonly unknown[],
): AgentKillSwitchCursorPosition {
  if (
    raw.length !== 3 ||
    (raw[0] !== "tenant" && raw[0] !== "agent") ||
    typeof raw[1] !== "string" ||
    !TIMESTAMP_CURSOR_RE.test(raw[1]) ||
    typeof raw[2] !== "string" ||
    !UUID_SHAPE.test(raw[2])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1], raw[2]] as const;
}

/**
 * The deployment codec for agent cursors. Each call returns a fresh lazily-resolved env codec;
 * missing or invalid `PAGINATION_CURSOR_KEYS` is reported only when a cursor is actually
 * encoded/decoded (never for a first/final page with no cursor); tests inject a fixed-key codec.
 */
export function agentCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
