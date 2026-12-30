import { useEffect, useState } from "react";
import { listDocumentOps } from "../../documents/document-ops";
import { runBrowserBackground } from "../../platform/browser-observability";
import {
  type DocumentActivityLabels,
  formatDocumentActivity,
  pickActivityOp,
} from "../../documents/format-document-activity";

const POLL_MS = 30_000;

export function useDocumentActivity(
  documentId: string | null | undefined,
  labels: DocumentActivityLabels | null,
  refreshKey: number,
  opts?: { enabled?: boolean },
): string | null {
  const [activity, setActivity] = useState<string | null>(null);
  const enabled = opts?.enabled ?? true;

  useEffect(() => {
    if (!documentId || !labels || !enabled) {
      setActivity(null);
      return;
    }

    let cancelled = false;

    const load = async (generation: number) => {
      try {
        const { items } = await listDocumentOps(documentId, { limit: 10 });
        if (cancelled || generation !== refreshKey) return;
        const latest = pickActivityOp(items);
        setActivity(latest ? formatDocumentActivity(latest, labels) : null);
      } catch {
        if (!cancelled) setActivity(null);
      }
    };

    // Activity polling is background; it must not become a user-action child.
    void runBrowserBackground(() => load(refreshKey));
    const timer = window.setInterval(
      () => void runBrowserBackground(() => load(refreshKey)),
      POLL_MS,
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [documentId, labels, refreshKey, enabled]);

  return activity;
}
