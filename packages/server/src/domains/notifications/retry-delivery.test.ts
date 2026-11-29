import { describe, expect, it, vi } from "vitest";
import { createNotificationsService } from "./service";

const ORG = "org-1";
const DELIVERY = "delivery-1";

function serviceWith(row: Record<string, unknown>) {
  const updateDelivery = vi.fn(async () => undefined);
  const add = vi.fn(async () => ({ id: `job-${DELIVERY}` }));
  const storage = {
    findDelivery: vi.fn(async () => row),
    updateDelivery,
  };

  const service = createNotificationsService({
    secrets: { resolveCommsCredentials: vi.fn(async () => null) },
    storage: storage as never,
    queue: (() => ({ add })) as never,
    content: { resolveFieldLabel: vi.fn() } as never,
    contacts: {} as never,
  } as never);

  return { service, updateDelivery, add };
}

const failedRow = {
  id: DELIVERY,
  orgId: ORG,
  channel: "email" as const,
  status: "failed",
  purpose: "transactional",
  bodyHtml: "<p>hi</p>",
  bodyText: null,
  subject: "hi",
  attemptCount: 3,
  toAddress: "a@example.com",
};

describe("retryDelivery", () => {
  it("enqueues once with a deterministic job id and does not pre-write the row", async () => {
    const { service, updateDelivery, add } = serviceWith(failedRow);

    const result = await service.retryDelivery(ORG, DELIVERY);

    // The pair "mark queued, then enqueue" was the unreconciled part: a crash between them stranded the
    // delivery. The job id makes a double click a no-op while the job is pending, and the worker owns the
    // transition when it starts.
    expect(updateDelivery).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith(
      "send",
      expect.objectContaining({ deliveryId: DELIVERY, orgId: ORG }),
      expect.objectContaining({ jobId: `retry:${DELIVERY}`, removeOnComplete: true }),
    );
    expect(result).toMatchObject({ deliveryId: DELIVERY });
  });

  it("refuses a delivery that is not failed", async () => {
    const { service, add } = serviceWith({ ...failedRow, status: "sent" });

    await expect(service.retryDelivery(ORG, DELIVERY)).rejects.toMatchObject({ httpStatus: 409 });
    expect(add).not.toHaveBeenCalled();
  });

  it("refuses an email delivery with no stored content", async () => {
    const { service } = serviceWith({ ...failedRow, bodyHtml: null, subject: null });

    await expect(service.retryDelivery(ORG, DELIVERY)).rejects.toMatchObject({ httpStatus: 409 });
  });
});
