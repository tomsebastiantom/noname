import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { type CapabilityContext, capabilityDescriptor } from "./types";

/**
 * RFC-CLEANUP-001: `CapabilityContext` has one definition, here. The copy that used to live in the
 * server lacked this field in the verticals typing, which hid the rate-limit path from handlers.
 */
describe("capability context (single definition)", () => {
  it("a vertical handler receives the client address the server supplies", async () => {
    const seen: Array<string | undefined> = [];
    const descriptor = capabilityDescriptor(
      async (_input, context) => {
        seen.push(context.clientAddress);
        return { ok: true };
      },
      "query",
      PERMISSIONS.STOREFRONT_VIEW,
      { extension: "commerce" },
    );

    await descriptor.handler(
      {},
      {
        orgId: "org-1",
        requestId: "req-1",
        idempotencyKey: "key-1",
        clientAddress: "203.0.113.7",
      },
    );

    expect(seen).toEqual(["203.0.113.7"]);
  });

  it("keeps clientAddress optional, so a non-anonymous caller still type-checks", () => {
    const context: CapabilityContext = {
      orgId: "org-1",
      requestId: "req-1",
      idempotencyKey: "key-1",
    };
    expect(context.clientAddress).toBeUndefined();
  });
});
