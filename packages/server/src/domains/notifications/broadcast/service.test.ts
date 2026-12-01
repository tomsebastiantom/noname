import { describe, expect, it, vi } from "vitest";
import { createBroadcastModule, SYNC_BROADCAST_LIMIT } from "./service";

/**
 * `SRV-CM-05` step 1: the extracted module is tested directly, not through a seam on the service interface.
 *
 * These cover the module's own contract — the counts it answers and the ordering guarantee that makes a retried broadcast safe — while the
 * service's delegates keep the existing `broadcast.test.ts` coverage.
 */
const ORG = "org-1";

function module(contacts: Record<string, { email: string | null; phone: string | null }>) {
  const notify = vi.fn(async () => ({ skipped: false }));
  const listAudienceMembers = vi.fn(async () => Object.keys(contacts));
  const built = createBroadcastModule({
    storage: {
      findContactByUserId: vi.fn(async (_orgId: string, userId: string) => {
        const contact = contacts[userId];
        return contact ? { id: `c-${userId}`, email: contact.email, phone: contact.phone } : null;
      }),
    },
    notify,
    listAudienceMembers,
  });
  return { built, notify };
}

describe("broadcast module", () => {
  it("counts sent, skipped and failed per recipient", async () => {
    const { built } = module({
      u1: { email: "one@example.com", phone: null },
      u2: { email: null, phone: null },
    });

    const result = await built.broadcast(ORG, { audienceKey: "newsletter", trigger: "welcome" });

    expect(result).toMatchObject({ recipients: 2, sent: 1, skipped: 1, failed: 0, status: "done" });
    expect(result.broadcastId).toBeTruthy();
  });

  it("keys idempotency per recipient so a retry cannot double-send", async () => {
    const { built, notify } = module({ u1: { email: "one@example.com", phone: null } });

    const result = await built.broadcast(ORG, { audienceKey: "a", trigger: "welcome" });

    expect(notify).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ idempotencyKey: `broadcast:${result.broadcastId}:u1` }),
    );
  });

  it("refuses to broadcast when audiences are not wired", async () => {
    const built = createBroadcastModule({
      storage: { findContactByUserId: vi.fn(async () => null) },
      notify: vi.fn(async () => ({ skipped: false })),
    });

    await expect(
      built.broadcast(ORG, { audienceKey: "a", trigger: "welcome" }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("keeps the synchronous threshold with the module", () => {
    expect(SYNC_BROADCAST_LIMIT).toBe(200);
  });
});
