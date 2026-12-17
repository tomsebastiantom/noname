import {
  type PreviewCommentDto,
  type PreviewCommentList,
  type PreviewDecisionTrace,
  previewCommentDtoSchema,
  previewCommentListSchema,
  previewDecisionTraceSchema,
  previewRoutes,
} from "@noname/contracts/edge";
import { apiFetchDataParsed } from "../../lib/api";
import { buildPageUrl } from "../../lib/pagination";

/**
 * The comment + decision-trace transport.
 *
 * Three endpoints, all under the preview route table so the client never spells an `/api/...` path (the
 * `check:contracts` path-literal ratchet) and every response is parsed through the edge contract (CON-01).
 * The reviewer's own comment write is not here: it is a plain form on the server-rendered review page,
 * because the reviewer has no bundle.
 */

export type PreviewComment = PreviewCommentDto;
export type PreviewComments = PreviewCommentList;
export type PreviewTrace = PreviewDecisionTrace;

/** The thread for one changeset and page. The server already annotated orphans and carry-forward. */
export async function loadPreviewComments(
  snapshotId: string,
  pageKey: string,
): Promise<PreviewComments> {
  // The editor thread is shown whole; read the complete collection through factual cursor pages
  // instead of silently truncating the first one. Search/filter is not simulated here.
  const baseUrl = previewRoutes.comments(snapshotId, pageKey);
  const items: PreviewComments["items"] = [];
  let nextCursor: string | null = null;
  do {
    const page: PreviewComments = await apiFetchDataParsed(
      buildPageUrl(baseUrl, { limit: 200, cursor: nextCursor }),
      previewCommentListSchema,
    );
    items.push(...page.items);
    nextCursor = page.nextCursor;
  } while (nextCursor);
  return { snapshotId, items, nextCursor: null };
}

export async function addPreviewComment(input: {
  snapshotId: string;
  pageKey: string;
  elementId: string | null;
  /** The locale the page is being edited in; the server records it on the thread. */
  locale: string | null;
  body: string;
}): Promise<PreviewComment> {
  return apiFetchDataParsed(previewRoutes.commentCreate, previewCommentDtoSchema, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}

/** Resolve or reopen. Agency-only on the server; a reviewer's token has no route here. */
export async function resolvePreviewComment(
  id: string,
  resolved: boolean,
): Promise<PreviewComment> {
  return apiFetchDataParsed(previewRoutes.commentResolve(id), previewCommentDtoSchema, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resolved }),
  });
}

/** Why this changeset is (or is not) promotable — the readable decision trace. */
export async function loadPreviewDecisionTrace(snapshotId: string): Promise<PreviewTrace> {
  return apiFetchDataParsed(previewRoutes.trace(snapshotId), previewDecisionTraceSchema);
}
