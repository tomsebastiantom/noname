import { notificationRouteTable, notificationStreamPath } from "@noname/contracts";
import { useEffect, useRef } from "react";
import { getAccessToken, hydrateTokenFromCookie, sessionUserId } from "../../auth/session";
import { apiFetchDataParsed } from "../../lib/api";

/** Live inbox refresh via SSE (`GET /api/notifications/stream`). Falls back to caller polling if no token. */
export function useCommsInboxStream(onInboxEvent: () => void, enabled = true): void {
  const callbackRef = useRef(onInboxEvent);
  callbackRef.current = onInboxEvent;

  useEffect(() => {
    if (!enabled) return;
    if (typeof EventSource === "undefined") return;

    hydrateTokenFromCookie();
    const token = getAccessToken();
    const userId = sessionUserId();
    if (!token || !userId) return;

    let source: EventSource | null = null;
    let cancelled = false;

    void (async () => {
      try {
        const ticket = await apiFetchDataParsed(
          notificationRouteTable.streamTicket.path,
          notificationRouteTable.streamTicket.response,
          { method: "POST" },
        );
        if (cancelled) return;
        // SSE, not a JSON route: the stream is opened by the browser's EventSource, so it is not in the route table (and the literal guard counts it).
        const url = `${notificationStreamPath}?stream_ticket=${encodeURIComponent(ticket.ticket)}`;
        source = new EventSource(url);
      } catch {
        if (cancelled) return;
        const url = `${notificationStreamPath}?access_token=${encodeURIComponent(token)}`;
        source = new EventSource(url);
      }

      source.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data) as { type?: string; userId?: string };
          if (payload.type === "comms.inbox" && payload.userId === userId) {
            callbackRef.current();
          }
        } catch {
          // Ignore malformed SSE payloads.
        }
      };
    })();

    return () => {
      cancelled = true;
      source?.close();
    };
  }, [enabled]);
}
