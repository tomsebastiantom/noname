import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CommsInboxItem,
  loadCommsInbox,
  loadCommsInboxUnreadCount,
  markAllCommsInboxRead,
  markCommsInboxRead,
} from "../../auth/notifications-settings";
import { isLoggedIn } from "../../auth/session";
import { useCommsInboxStream } from "./useCommsInboxStream";

const TOP_BAR_INBOX_LIMIT = 5;

/**
 * The personal notification read model for the admin shell.
 *
 * The top bar is present on every admin page, so its unread count is loaded once and kept in step
 * with the existing user-scoped inbox stream. It deliberately uses the existing account inbox
 * endpoints: no new notification contract is introduced here.
 *
 * `markRead`/`markAllRead` update local state only after the server confirms the write. A failed
 * write leaves the row unread and surfaces the panel error, rather than claiming a state the server
 * never stored.
 */
export interface AdminShellNotifications {
  unread: number;
  items: CommsInboxItem[];
  loading: boolean;
  error: boolean;
  refresh: () => void;
  markRead: (itemId: string) => void;
  markAllRead: () => void;
}

export function useAdminShellNotifications(): AdminShellNotifications {
  const loggedIn = isLoggedIn();
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<CommsInboxItem[]>([]);
  const [loading, setLoading] = useState(loggedIn);
  const [error, setError] = useState(false);
  const requestRef = useRef(0);
  const loadedRef = useRef(false);

  const refresh = useCallback(() => {
    if (!loggedIn) {
      setUnread(0);
      setItems([]);
      setLoading(false);
      setError(false);
      return;
    }
    const request = ++requestRef.current;
    if (!loadedRef.current) setLoading(true);
    setError(false);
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
      } catch {
        if (request !== requestRef.current) return;
        setLoading(false);
        setError(true);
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
      if (!target || target.readAt) return;
      void (async () => {
        try {
          const updated = await markCommsInboxRead(itemId);
          setItems((current) =>
            current.map((item) =>
              item.id === updated.id ? { ...item, readAt: updated.readAt } : item,
            ),
          );
          setUnread((current) => Math.max(0, current - 1));
          setError(false);
        } catch {
          setError(true);
        }
      })();
    },
    [items],
  );

  const markAllRead = useCallback(() => {
    if (unread === 0) return;
    void (async () => {
      try {
        await markAllCommsInboxRead();
        const readAt = new Date().toISOString();
        setItems((current) => current.map((item) => (item.readAt ? item : { ...item, readAt })));
        setUnread(0);
        setError(false);
      } catch {
        setError(true);
      }
    })();
  }, [unread]);

  return { unread, items, loading, error, refresh, markRead, markAllRead };
}
