import { eventBus } from "../../../kernel/runtime/event-bus";
import { broadcast, flagsTopic } from "../../../platform/sse-manager";
import { FlagEvents } from "../events";

function broadcastFlagChange(data: unknown): void {
  const payload = data as { orgId?: string; key?: string };
  if (payload?.orgId && payload?.key) {
    broadcast(flagsTopic(payload.orgId), { key: payload.key });
  }
}

/** SSE: broadcast flag changes to connected admin clients. */
export function registerFlagListeners(onFlagChange?: (orgId: string) => void): void {
  for (const event of [FlagEvents.CREATED, FlagEvents.UPDATED, FlagEvents.DELETED] as const) {
    eventBus.subscribe(event, async (data) => {
      broadcastFlagChange(data);
      const orgId = (data as { orgId?: unknown } | null)?.orgId;
      if (typeof orgId === "string" && orgId) onFlagChange?.(orgId);
    });
  }
}
