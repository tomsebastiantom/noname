import { describe, expect, it, vi } from "vitest";
import { enqueueProvisioningOn, type ProvisioningQueuePort, provisioningJobId } from "./queue";

/**
 * The retry half of the queue: a terminal job must be *replaced*, not deduped away.
 *
 * The defect this pins (P1 of the delta review): `enqueueProvisioning` adds with a fixed `jobId` and BullMQ 5
 * returns the retained job instead of pushing when one already exists. With `removeOnFail: 200` a failed run is
 * retained, so the signup retry endpoint — whose entire purpose is the failed run — enqueued nothing and reported
 * success. Only a real queue could observe that, which is why the rule now lives behind this narrow port.
 */
function fakeQueue(state: string | null) {
  const removed = vi.fn(async () => undefined);
  const added = vi.fn(async () => undefined);
  const queue: ProvisioningQueuePort = {
    async getJob(jobId) {
      if (state === null) return null;
      // The id is part of the contract: one run per tenant.
      expect(jobId).toBe(provisioningJobId("org-1"));
      return { getState: async () => state, remove: removed };
    },
    add: added,
  };
  return { queue, removed, added };
}

describe("provisioning enqueue", () => {
  for (const terminal of ["failed", "completed"]) {
    it(`replaces a ${terminal} job so the retry actually runs`, async () => {
      const { queue, removed, added } = fakeQueue(terminal);
      await expect(enqueueProvisioningOn(queue, "org-1")).resolves.toBe("enqueued");
      expect(removed).toHaveBeenCalledTimes(1);
      expect(added).toHaveBeenCalledTimes(1);
      const [name, data, options] = added.mock.calls[0] as unknown as [
        string,
        { orgId: string },
        Record<string, unknown>,
      ];
      expect(name).toBe("provision");
      expect(data.orgId).toBe("org-1");
      // Still one run per tenant, and still retried by BullMQ itself if the worker dies mid-step.
      expect(options.jobId).toBe("provisioning-org-1");
      expect(options.attempts).toBeGreaterThan(1);
      expect(options.removeOnFail).toBe(200);
    });
  }

  for (const live of ["waiting", "active", "delayed", "prioritized", "waiting-children"]) {
    it(`does not duplicate a ${live} job`, async () => {
      const { queue, removed, added } = fakeQueue(live);
      await expect(enqueueProvisioningOn(queue, "org-1")).resolves.toBe("already-running");
      expect(removed).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
    });
  }

  it("enqueues when there is no job for the tenant", async () => {
    const { queue, removed, added } = fakeQueue(null);
    await expect(enqueueProvisioningOn(queue, "org-1")).resolves.toBe("enqueued");
    expect(removed).not.toHaveBeenCalled();
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("still enqueues when another replica removed the terminal job first", async () => {
    // The remove is best effort: the `add` is idempotent by jobId, so losing the race cannot create two jobs.
    const added = vi.fn(async () => undefined);
    const queue: ProvisioningQueuePort = {
      async getJob() {
        return {
          getState: async () => "failed",
          remove: async () => {
            throw new Error("job not found");
          },
        };
      },
      add: added,
    };
    await expect(enqueueProvisioningOn(queue, "org-1")).resolves.toBe("enqueued");
    expect(added).toHaveBeenCalledTimes(1);
  });
});
