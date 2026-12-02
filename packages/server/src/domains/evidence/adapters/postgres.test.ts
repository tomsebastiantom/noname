import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { createEvidencePostgresService } from "./postgres";

function conflictDb() {
  return {
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({ returning: async () => [] }),
      }),
    }),
  } as never;
}

describe("evidence conflict handling", () => {
  it("turns a duplicate record without an idempotency key into ConflictError", async () => {
    const service = createEvidencePostgresService(conflictDb());

    await expect(
      service.appendRecord({
        orgId: "org-1",
        type: "commerce.order.created",
        subjectType: "order",
        subjectId: "order-1",
        payload: {},
      } as never),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("turns a duplicate activity without an idempotency key into ConflictError", async () => {
    const service = createEvidencePostgresService(conflictDb());

    await expect(
      service.appendActivity({
        orgId: "org-1",
        type: "commerce.order.fulfilled",
        subjectType: "order",
        subjectId: "order-1",
      } as never),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
