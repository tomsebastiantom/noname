import { eventBus } from "../../kernel/runtime/event-bus";
import { FlagEvents } from "./events";

/**
 * Invalidate a tenant's cached serving-flag set when any replica publishes a flag change.
 *
 * This belongs to the flags domain, not to the SSE transport listener: SSE is a presentation
 * subscriber and may be removed or replaced without losing cache consistency.
 */
export function registerFlagCacheInvalidation(invalidate: (orgId: string) => void): void {
  for (const event of [FlagEvents.CREATED, FlagEvents.UPDATED, FlagEvents.DELETED] as const) {
    eventBus.subscribe(event, async (data) => {
      const orgId = (data as { orgId?: unknown } | null)?.orgId;
      if (typeof orgId === "string" && orgId) invalidate(orgId);
    });
  }
}
