import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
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

export interface AgentListPageRequest {
  /** Effective limit after endpoint capping. */
  limit: number;
  position: AgentListCursorPosition | null;
}

export const AGENT_TASKS_CURSOR_KIND = "agents.tasks";
export const AGENT_DRAFTS_CURSOR_KIND = "agents.drafts";
export const AGENT_LIST_SORT = "createdAt:desc,id:desc";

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

const TIMESTAMP_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate the decoded `[timestampLiteral, uuid]` position tuple owned by the agent lists. */
export function assertAgentListCursorPosition(
  raw: readonly unknown[],
): AgentListCursorPosition {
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

let processAgentCursorCodec: CursorCodec | null = null;

/**
 * The deployment codec for agent cursors; memoised so encode and decode use the same key set.
 * Missing/invalid `PAGINATION_CURSOR_KEYS` throws (no hardcoded key); tests inject a fixed-key codec.
 */
export function agentCursorCodec(): CursorCodec {
  if (!processAgentCursorCodec) processAgentCursorCodec = cursorCodecFromEnv();
  return processAgentCursorCodec;
}
