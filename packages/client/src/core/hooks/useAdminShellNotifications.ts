import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CommsInboxItem,
  loadCommsInbox,
  loadCommsInboxUnreadCount,
  markAllCommsInboxRead,
  markCommsInboxRead,
} from "../../auth/notifications-settings";
import { hasSessionHint } from "../../auth/session";
import { useCommsInboxStream } from "./useCommsInboxStream";

const TOP_BAR_INBOX_LIMIT = 5;

type FailedWrite = { kind: "read"; itemId: string } | { kind: "all" };

/**
 * The personal notification read model for the admin shell.
 *
 * The top bar is present on every admin page, so its unread count is loaded once and kept in step
 * with the existing user-scoped inbox stream. It deliberately uses the existing account inbox
 * endpoints: no new notification contract is introduced here.
 *
 * Read failures and write failures are kept distinct. A failed mark-read leaves the row unread and
 * can be retried as that same write; a failed list load is retried as a load. A confirmed write
 * reconciles against the authoritative unread count instead of trusting a local decrement.
 */
export interface AdminShellNotifications {
  unread: number;
  items: CommsInboxItem[];
  loading: boolean;
  loadError: boolean;
  writeError: boolean;
  refresh: () => void;
  retryWrite: () => void;
  markRead: (itemId: string) => void;
  markAllRead: () => void;
}

export function useAdminShellNotifications(): AdminShellNotifications {
  const loggedIn = hasSessionHint();
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<CommsInboxItem[]>([]);
  const [loading, setLoading] = useState(loggedIn);
  const [loadError, setLoadError] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const requestRef = useRef(0);
  const loadedRef = useRef(false);
  const readInFlightRef = useRef(new Set<string>());
  const allInFlightRef = useRef(false);
  const failedWriteRef = useRef<FailedWrite | null>(null);

  const refresh = useCallback(() => {
    if (!loggedIn) {
      setUnread(0);
      setItems([]);
      setLoading(false);
      setLoadError(false);
      return;
    }
    const request = ++requestRef.current;
    if (!loadedRef.current) setLoading(true);
    setLoadError(false);
    void (async () => {
      try {
        const [nextUnread, page] = await Promise.all([
          loadCommsInboxUnreadCount(),
          loadCommsInbox({ limit: TOP_BAR_INBOX_LIMIT }),
        ]);
        if (request !== requestRef.current) return;
        loadedRef.current = true;
        setUnread(nextUnread);
        setItems(page.items);
        setLoading(false);
        // A reconciliation read may discover that a write that looked failed actually landed.
        const failed = failedWriteRef.current;
        if (
          failed?.kind === "read" &&
          page.items.find((item) => item.id === failed.itemId)?.readAt
        ) {
          failedWriteRef.current = null;
          setWriteError(false);
        } else if (failed?.kind === "all" && nextUnread === 0) {
          failedWriteRef.current = null;
          setWriteError(false);
        }
      } catch {
        if (request !== requestRef.current) return;
        setLoading(false);
        setLoadError(true);
      }
    })();
  }, [loggedIn]);

  useEffect(() => {
    refresh();
    return () => {
      requestRef.current += 1;
    };
  }, [refresh]);

  useCommsInboxStream(refresh, loggedIn);

  const markRead = useCallback(
    (itemId: string) => {
      const target = items.find((item) => item.id === itemId);
      if (!target) return;
      if (target.readAt) {
        if (failedWriteRef.current?.kind === "read" && failedWriteRef.current.itemId === itemId) {
          failedWriteRef.current = null;
          setWriteError(false);
        }
        return;
      }
      if (readInFlightRef.current.has(itemId)) return;
      readInFlightRef.current.add(itemId);
      // Any list read that started before this mutation is now stale.
      requestRef.current += 1;
      setWriteError(false);
      void (async () => {
        try {
          const updated = await markCommsInboxRead(itemId);
          setItems((current) =>
            current.map((item) =>
              item.id === updated.id ? { ...item, readAt: updated.readAt } : item,
            ),
          );
          setUnread((current) => Math.max(0, current - 1));
          failedWriteRef.current = null;
          setWriteError(false);
          refresh();
        } catch {
          failedWriteRef.current = { kind: "read", itemId };
          setWriteError(true);
        } finally {
          readInFlightRef.current.delete(itemId);
        }
      })();
    },
    [items, refresh],
  );

  const markAllRead = useCallback(() => {
    if (allInFlightRef.current) return;
    if (unread === 0) {
      if (failedWriteRef.current?.kind === "all") {
        failedWriteRef.current = null;
        setWriteError(false);
      }
      return;
    }
    allInFlightRef.current = true;
    requestRef.current += 1;
    setWriteError(false);
    void (async () => {
      try {
        await markAllCommsInboxRead();
        const readAt = new Date().toISOString();
        setItems((current) => current.map((item) => (item.readAt ? item : { ...item, readAt })));
        setUnread(0);
        failedWriteRef.current = null;
        setWriteError(false);
        refresh();
      } catch {
        failedWriteRef.current = { kind: "all" };
        setWriteError(true);
      } finally {
        allInFlightRef.current = false;
      }
    })();
  }, [refresh, unread]);

  const retryWrite = useCallback(() => {
    const failed = failedWriteRef.current;
    if (!failed) return;
    if (failed.kind === "read") {
      const target = items.find((item) => item.id === failed.itemId);
      if (!target) {
        failedWriteRef.current = null;
        setWriteError(false);
        return;
      }
      markRead(failed.itemId);
    } else {
      markAllRead();
    }
  }, [items, markAllRead, markRead]);

  return {
    unread,
    items,
    loading,
    loadError,
    writeError,
    refresh,
    retryWrite,
    markRead,
    markAllRead,
  };
}
