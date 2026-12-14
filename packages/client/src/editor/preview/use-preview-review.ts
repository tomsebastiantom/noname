import { useCallback, useEffect, useRef, useState } from "react";
import { formatApiError } from "../../lib/api";
import type { EditorShellLabels } from "../schemas/components";
import {
  addPreviewComment,
  loadPreviewComments,
  loadPreviewDecisionTrace,
  type PreviewComment,
  type PreviewTrace,
  resolvePreviewComment,
} from "./review-api";

/**
 * The review panel's state: the thread for one changeset + page, and the decision trace for the changeset.
 *
 * Refetched together on every mutation instead of patching local state: the server derives `orphaned`,
 * carry-forward and `stale`, so a client-side patch would show an answer the server did not give. The two
 * reads are independent — a comment failure must not hide the trace, and vice versa — so they settle
 * separately and each keeps its own error.
 */
export function usePreviewReview(input: {
  snapshotId: string | null;
  pageKey: string;
  /** The locale the editor is showing; recorded on a new comment. */
  locale: string | null;
  labels: EditorShellLabels;
}) {
  const { snapshotId, pageKey, locale, labels } = input;
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const [comments, setComments] = useState<PreviewComment[]>([]);
  const [trace, setTrace] = useState<PreviewTrace | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    if (!snapshotId) {
      setComments([]);
      setTrace(null);
      return;
    }
    setLoading(true);
    setError(null);
    const [list, decision] = await Promise.allSettled([
      loadPreviewComments(snapshotId, pageKey),
      loadPreviewDecisionTrace(snapshotId),
    ]);
    if (!mounted.current) return;
    if (list.status === "fulfilled") setComments(list.value.comments);
    if (decision.status === "fulfilled") setTrace(decision.value);
    const failure = [list, decision].find((result) => result.status === "rejected");
    if (failure?.status === "rejected") {
      setError(formatApiError(failure.reason, labelsRef.current.reviewLoadError));
    }
    setLoading(false);
  }, [snapshotId, pageKey]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const addComment = useCallback(
    async (body: string, anchor?: { elementId: string | null }) => {
      if (!snapshotId) return;
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await addPreviewComment({
          snapshotId,
          pageKey,
          elementId: anchor?.elementId ?? null,
          locale,
          body,
        });
        if (!mounted.current) return;
        setNotice(labelsRef.current.reviewAddedNotice);
        await refresh();
      } catch (cause) {
        if (mounted.current) setError(formatApiError(cause, labelsRef.current.reviewAddError));
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [snapshotId, pageKey, locale, refresh],
  );

  const resolve = useCallback(
    async (comment: PreviewComment, resolved: boolean) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await resolvePreviewComment(comment.id, resolved);
        if (!mounted.current) return;
        setNotice(
          resolved
            ? labelsRef.current.reviewResolvedNotice
            : labelsRef.current.reviewReopenedNotice,
        );
        await refresh();
      } catch (cause) {
        if (mounted.current) setError(formatApiError(cause, labelsRef.current.reviewUpdateError));
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [refresh],
  );

  return { comments, trace, loading, busy, error, notice, refresh, addComment, resolve };
}
