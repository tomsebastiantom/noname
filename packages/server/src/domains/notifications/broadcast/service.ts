import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import type { NotificationsStorage } from "../adapters/postgres";
import type { BroadcastStore, NotifyInput, SendEmailResult } from "../ports";

/**
 * "Message everyone in this audience" (RFC-COMMS-004 §3), extracted from `service.ts` as step 1 of `SRV-CM-05`.
 *
 * One notify per member, each with its own idempotency key, so a retried broadcast cannot double-send and one person's failure does not stop
 * the rest. The store type is the service's own (`BroadcastStore` in `ports.ts`), so the two cannot drift.
 */

/** A broadcast stops being synchronous above this many recipients. */
export const SYNC_BROADCAST_LIMIT = 200;

export interface BroadcastDeps {
  /** Only the method this module calls. */
  storage: Pick<NotificationsStorage, "findContactByUserId">;
  notify: (orgId: string, input: NotifyInput) => Promise<SendEmailResult>;
  listAudienceMembers?: (orgId: string, audienceKey: string, limit: number) => Promise<string[]>;
  broadcasts?: BroadcastStore;
  enqueueBroadcast?: (id: string, orgId: string) => Promise<void>;
}

export function createBroadcastModule(deps: BroadcastDeps) {
  async function deliverRecipient(
    broadcastId: string,
    input: { orgId: string; userId: string; trigger: string; variables: Record<string, string> },
  ): Promise<"sent" | "skipped" | "failed"> {
    const contact = await deps.storage.findContactByUserId(input.orgId, input.userId);
    if (!contact || (!contact.email && !contact.phone)) return "skipped";

    try {
      const result = await deps.notify(input.orgId, {
        trigger: input.trigger,
        to: contact.email ?? "",
        phone: contact.phone ?? undefined,
        userId: input.userId,
        variables: input.variables,
        idempotencyKey: `broadcast:${broadcastId}:${input.userId}`,
      });
      return result.skipped ? "skipped" : "sent";
    } catch (cause) {
      noteSwallowed("notifications.broadcast-recipient", cause);
      return "failed";
    }
  }

  return {
    async broadcast(
      orgId: string,
      input: {
        audienceKey: string;
        trigger: string;
        variables?: Record<string, string>;
        limit?: number;
      },
    ) {
      if (!deps.listAudienceMembers) {
        throw new ServiceUnavailableError("Audiences are not available in this deployment");
      }
      const limit = Math.min(Math.max(input.limit ?? 500, 1), 50_000);
      const userIds = await deps.listAudienceMembers(orgId, input.audienceKey, limit);

      // Small enough to finish in the request: answer with the real counts.
      if (userIds.length <= SYNC_BROADCAST_LIMIT || !deps.broadcasts || !deps.enqueueBroadcast) {
        const broadcastId = crypto.randomUUID();
        let sent = 0;
        let skipped = 0;
        let failed = 0;

        for (const userId of userIds) {
          const outcome = await deliverRecipient(broadcastId, {
            orgId,
            userId,
            trigger: input.trigger,
            variables: input.variables ?? {},
          });
          if (outcome === "sent") sent += 1;
          else if (outcome === "skipped") skipped += 1;
          else failed += 1;
        }

        return {
          broadcastId,
          recipients: userIds.length,
          sent,
          skipped,
          failed,
          status: "done" as const,
        };
      }

      // Too big for one request: snapshot the members, queue it, tell the operator it is running.
      const row = await deps.broadcasts.create({
        orgId,
        audienceKey: input.audienceKey,
        trigger: input.trigger,
        variables: input.variables ?? {},
        recipients: userIds,
      });
      await deps.enqueueBroadcast(row.id, orgId);
      return {
        broadcastId: row.id,
        recipients: userIds.length,
        sent: 0,
        skipped: 0,
        failed: 0,
        status: "queued" as const,
      };
    },

    async getBroadcastStatus(orgId: string, id: string) {
      if (!deps.broadcasts) return null;
      const row = await deps.broadcasts.get(orgId, id);
      return row
        ? {
            id: row.id,
            status: row.status,
            total: row.total,
            sent: row.sent,
            skipped: row.skipped,
            failed: row.failed,
            error: row.error,
          }
        : null;
    },

    /** One batch of a queued broadcast; the worker calls this until `done`. */
    async runBroadcastBatch(id: string, batchSize = SYNC_BROADCAST_LIMIT) {
      if (!deps.broadcasts) return null;
      const claimed = await deps.broadcasts.claim(id, batchSize);
      if (!claimed) return null;

      let sent = 0;
      let skipped = 0;
      let failed = 0;
      for (const userId of claimed.recipients) {
        const outcome = await deliverRecipient(id, {
          orgId: claimed.orgId,
          userId,
          trigger: claimed.trigger,
          variables: claimed.variables,
        });
        if (outcome === "sent") sent += 1;
        else if (outcome === "skipped") skipped += 1;
        else failed += 1;
      }

      await deps.broadcasts.record(id, { sent, skipped, failed }, { done: claimed.done });
      return { done: claimed.done, sent, skipped, failed };
    },
  };
}
