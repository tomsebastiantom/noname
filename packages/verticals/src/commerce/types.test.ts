import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type CapabilityContext,
  capabilityDescriptor,
  capabilityToolDescriptor,
  resolveCapabilityMetadata,
} from "./types";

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

  it("hands a handler the prepared actor and run context, with declared metadata intact", async () => {
    const seen: CapabilityContext[] = [];
    const descriptor = capabilityDescriptor(
      async (_input, context) => {
        seen.push(context);
        return { ok: true };
      },
      "command",
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      {
        extension: "commerce",
        effect: "propose",
        exposure: "internal",
        approval: "human",
      },
    );
    const actor = {
      userId: "user-1",
      agent: { kind: "internal" as const, id: "site_builder" },
      grantId: "grant-1",
      channel: "internal" as const,
    };
    const run = {
      runId: "run-1",
      rootRunId: "root-1",
      parentRunId: "parent-1",
      depth: 2,
    };

    await descriptor.handler(
      {},
      {
        orgId: "org-1",
        actorId: "user-1",
        requestId: "req-1",
        idempotencyKey: "key-1",
        actor,
        run,
      },
    );

    expect(seen[0]?.actor).toEqual(actor);
    expect(seen[0]?.run).toEqual(run);
    expect(descriptor.effect).toBe("propose");
    expect(descriptor.exposure).toBe("internal");
    expect(descriptor.approval).toBe("human");
  });
});

describe("capability metadata defaults (AR-B1)", () => {
  it("keeps an existing query a read and an existing command an apply", () => {
    expect(resolveCapabilityMetadata({ kind: "query" })).toEqual({
      effect: "read",
      exposure: "external",
      approval: "none",
    });
    expect(resolveCapabilityMetadata({ kind: "command" })).toEqual({
      effect: "apply",
      exposure: "external",
      approval: "none",
    });
  });

  it("marks a publishable-key capability public and preserves explicit declarations", () => {
    expect(resolveCapabilityMetadata({ kind: "command", publicAccess: "publishable-key" })).toEqual(
      {
        effect: "apply",
        exposure: "public",
        approval: "none",
      },
    );
    expect(
      resolveCapabilityMetadata({
        kind: "query",
        effect: "propose",
        exposure: "internal",
        approval: "human",
      }),
    ).toEqual({ effect: "propose", exposure: "internal", approval: "human" });
  });
});

/**
 * F3: the agent-facing tool schema is generated from the handler's own Zod object. The descriptor
 * type is transport-neutral — it lives with the capability contract, not with the MCP module — so
 * this helper is the one place the JSON-Schema rule exists.
 */
describe("capability tool descriptor", () => {
  it("builds an object-rooted schema from the same object the handler parses", () => {
    const input = z.object({
      orderId: z.string().uuid(),
      reason: z.string().trim().min(3).max(500),
      note: z.string().optional(),
    });
    const descriptor = capabilityToolDescriptor("Read one order.", input);
    expect(descriptor.description).toBe("Read one order.");
    expect(descriptor.inputSchema).toMatchObject({
      type: "object",
      required: ["orderId", "reason"],
      properties: {
        orderId: { type: "string", format: "uuid" },
        reason: { type: "string", minLength: 3, maxLength: 500 },
      },
    });
    // A tool describes its arguments; the dialect URI is not repeated in every tool.
    expect("$schema" in descriptor.inputSchema).toBe(false);
  });
});
