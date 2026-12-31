import { notificationRouteTable, notificationStreamPath } from "@noname/contracts";
import { useEffect, useRef } from "react";
import { readSessionSnapshot } from "../../auth/session-snapshot";
import { apiFetchDataParsed } from "../../lib/api";

/**
 * Live inbox refresh via SSE (`GET /api/notifications/stream`), ticket-only.
 *
 * EventSource cannot send an Authorization header or read the HttpOnly session cookie, so the stream is opened with
 * a short-lived ticket minted through an authenticated POST (which the edge does convert from the cookie). There is
 * no `?access_token=` fallback: a 401 on the stream or its ticket simply leaves the caller on polling.
 */
export function useCommsInboxStream(onInboxEvent: () => void, enabled = true): void {
  const callbackRef = useRef(onInboxEvent);
  callbackRef.current = onInboxEvent;

  useEffect(() => {
    if (!enabled) return;
    if (typeof EventSource === "undefined") return;

    let source: EventSource | null = null;
    let cancelled = false;

    void (async () => {
      try {
        const session = await readSessionSnapshot();
        if (cancelled || !session.userId) return;
        const userId = session.userId;
        const ticket = await apiFetchDataParsed(
          notificationRouteTable.streamTicket.path,
          notificationRouteTable.streamTicket.response,
          { method: "POST" },
        );
        if (cancelled) return;
        // SSE, not a JSON route: the stream is opened by the browser's EventSource, so it is not in the route table
        // (and the literal guard counts it).
        const url = `${notificationStreamPath}?stream_ticket=${encodeURIComponent(ticket.ticket)}`;
        source = new EventSource(url);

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
      } catch {
        // Not signed in, or the ticket endpoint answered 401/503: the caller keeps its polling fallback.
      }
    })();

    return () => {
      cancelled = true;
      source?.close();
    };
  }, [enabled]);
}
