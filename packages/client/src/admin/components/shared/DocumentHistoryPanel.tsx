import type {
  DocumentOpDto,
  DocumentOpsDto,
  ResourceLifecycle,
  ResourceOwner,
} from "@noname/contracts";
import { documentPublishOpPayloadSchema } from "@noname/contracts";
import { useEffect, useRef, useState } from "react";
import {
  getDocumentLifecycle,
  listDocumentOps,
  setDocumentOwner,
} from "../../../documents/document-ops";
import { formatApiError } from "../../../lib/api";
import {
  ResourceHistoryPanel,
  type ResourceHistoryEntry,
  type ResourceHistoryFilters,
} from "./ResourceHistoryPanel";
import type { DocumentHistoryLabels } from "./resource-history-labels";

/** Callable props use call-signature interfaces so the TSX copy guard does not read arrow types as text. */
interface DocumentCommand {
  (): Promise<unknown>;
}

interface ResourceChangedHandler {
  (change: "owner" | "archive" | "unarchive"): Promise<void> | void;
}

interface MutationPerform {
  (): Promise<void>;
}

export type DocumentHistoryPanelProps = {
  documentId: string;
  labels: DocumentHistoryLabels;
  previousLabel: string;
  nextLabel: string;
  canWrite: boolean;
  /** Domains with archive rules (e.g. only published layouts) can withhold the archive button. */
  archiveAllowed?: boolean;
  /** Bumped by the owning editor whenever the document row changes (save/publish/owner/etc.). */
  refreshKey: string | number | null | undefined;
  /** Domain-specific archive command (content archive route / layout archive route). */
  archive: DocumentCommand;
  /** Domain-specific unarchive command. */
  unarchive: DocumentCommand;
  /** Re-read the owner resource after a mutation so the editor sees the new status/revision. */
  onResourceChanged: ResourceChangedHandler;
};

const EMPTY_FILTERS: ResourceHistoryFilters = {
  from: "",
  to: "",
  actor: "",
  action: "",
  changedField: "",
};

function historyQuery(filters: ResourceHistoryFilters) {
  return {
    ...(filters.from ? { from: `${filters.from}T00:00:00.000Z` } : {}),
    ...(filters.to ? { to: `${filters.to}T23:59:59.999Z` } : {}),
    ...(filters.actor ? { actor: filters.actor } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.changedField ? { changedField: filters.changedField } : {}),
  };
}

function publishScope(op: DocumentOpDto, labels: DocumentHistoryLabels): string | undefined {
  if (op.operation !== "publish" || !op.payload) return undefined;
  const parsed = documentPublishOpPayloadSchema.safeParse(op.payload);
  if (!parsed.success) return undefined;
  const locales = (parsed.data.locales ?? []).filter((locale) => locale.length > 0);
  const shared = parsed.data.sharedPublished === true;
  if (locales.length === 0 && !shared) return undefined;
  return [...locales, ...(shared ? [labels.editHistoryScopeSharedLabel] : [])].join(", ");
}

function toHistoryEntries(
  ops: readonly DocumentOpDto[],
  labels: DocumentHistoryLabels,
): ResourceHistoryEntry[] {
  return ops.map((op) => {
    const scope = publishScope(op, labels);
    return {
      id: op.id,
      revision:
        op.operation === "publish"
          ? (op.sourceRevision ?? op.documentRevision ?? op.serverVersion)
          : (op.documentRevision ?? op.serverVersion),
      actor: { type: op.actorType, id: op.actorId },
      createdAt: op.createdAt,
      action: op.operation,
      changes: op.changes,
      ...(scope ? { scope } : {}),
    };
  });
}

/**
 * Domain-backed history for any document row (content entries, layouts, ...). Storage and HTTP stay
 * domain-owned; this component owns only the shared read/filters/paging plus owner and lifecycle
 * actions, and asks the host editor to refresh its own row after a mutation.
 */
export function DocumentHistoryPanel({
  documentId,
  labels,
  previousLabel,
  nextLabel,
  canWrite,
  archiveAllowed = true,
  refreshKey,
  archive,
  unarchive,
  onResourceChanged,
}: DocumentHistoryPanelProps) {
  const [ops, setOps] = useState<DocumentOpDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ResourceHistoryFilters>(EMPTY_FILTERS);
  const [lifecycle, setLifecycle] = useState<ResourceLifecycle | null>(null);
  const [mutation, setMutation] = useState<"owner" | "archive" | "unarchive" | null>(null);
  const requestRef = useRef(0);

  function applyPage(page: DocumentOpsDto, stack: Array<string | null>, index: number): void {
    setOps(page.items);
    setNextCursor(page.nextCursor);
    setCursors(stack);
    setPageIndex(index);
  }

  function requestPage(cursor: string | null, activeFilters: ResourceHistoryFilters) {
    return listDocumentOps(documentId, {
      ...historyQuery(activeFilters),
      order: "desc",
      ...(cursor !== null ? { cursor } : {}),
    });
  }

  async function fetchPage(
    cursor: string | null,
    activeFilters: ResourceHistoryFilters,
    stack: Array<string | null>,
    index: number,
  ): Promise<void> {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const page = await requestPage(cursor, activeFilters);
      if (request !== requestRef.current) return;
      applyPage(page, stack, index);
    } catch (cause) {
      if (request !== requestRef.current) return;
      setError(formatApiError(cause));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!documentId) return;
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    void Promise.all([requestPage(null, filters), getDocumentLifecycle(documentId)])
      .then(([page, nextLifecycle]) => {
        if (request !== requestRef.current) return;
        applyPage(page, [null], 0);
        setLifecycle(nextLifecycle);
      })
      .catch((cause) => {
        if (request !== requestRef.current) return;
        setError(formatApiError(cause));
      })
      .finally(() => {
        if (request === requestRef.current) setLoading(false);
      });
    return () => {
      if (request === requestRef.current) requestRef.current += 1;
    };
  }, [documentId, filters, refreshKey]);

  async function mutate(kind: "owner" | "archive" | "unarchive", perform: MutationPerform) {
    if (!canWrite || mutation) return;
    setMutation(kind);
    setError(null);
    try {
      await perform();
      await onResourceChanged(kind);
      if (kind !== "owner") setLifecycle(await getDocumentLifecycle(documentId));
      await fetchPage(null, filters, [null], 0);
    } catch (cause) {
      setError(formatApiError(cause));
    } finally {
      setMutation(null);
    }
  }

  function changeOwner(owner?: ResourceOwner | null): Promise<void> {
    return mutate("owner", async () => {
      setLifecycle(await setDocumentOwner(documentId, owner));
    });
  }

  async function changeLifecycle(action: "archive" | "unarchive"): Promise<void> {
    if (!canWrite || mutation) return;
    if (action === "archive" && !window.confirm(labels.archiveConfirmMessage)) return;
    await mutate(action, async () => {
      await (action === "archive" ? archive() : unarchive());
    });
  }

  return (
    <ResourceHistoryPanel
      labels={labels}
      previousLabel={previousLabel}
      nextLabel={nextLabel}
      entries={toHistoryEntries(ops, labels)}
      lifecycle={lifecycle}
      loading={loading}
      error={error}
      filters={filters}
      hasPrevious={pageIndex > 0}
      hasNext={Boolean(nextCursor)}
      canWrite={canWrite}
      unarchiving={mutation === "unarchive"}
      archiving={mutation === "archive"}
      ownerBusy={mutation !== null}
      onApplyFilters={(next) => {
        setFilters(next);
      }}
      onClearFilters={() => {
        setFilters(EMPTY_FILTERS);
      }}
      onPrevious={() => {
        if (pageIndex <= 0) return;
        const cursor = cursors[pageIndex - 1] ?? null;
        void fetchPage(cursor, filters, cursors.slice(0, pageIndex), pageIndex - 1);
      }}
      onNext={() => {
        if (!nextCursor) return;
        const stack = [...cursors.slice(0, pageIndex + 1), nextCursor];
        void fetchPage(nextCursor, filters, stack, pageIndex + 1);
      }}
      onAssignOwner={() => void changeOwner()}
      onClearOwner={() => void changeOwner(null)}
      onArchive={archiveAllowed ? () => void changeLifecycle("archive") : undefined}
      onUnarchive={() => void changeLifecycle("unarchive")}
    />
  );
}
