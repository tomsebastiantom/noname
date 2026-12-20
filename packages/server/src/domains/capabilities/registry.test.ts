import { describe, expect, it } from "vitest";
import {
  capabilityEntries,
  combineCapabilityRegistries,
  createCapabilityRegistry,
} from "./registry";

/**
 * VER-04: the registry accepted a `Record`, where a duplicate key has already been dropped by JavaScript before this code runs — so "silently overwrites a duplicate"
 * was true by construction. Entries make the duplicate a value the registry can reject.
 */
const handler = async () => ({ ok: true });

describe("capability registry", () => {
  it("rejects a duplicate entry instead of keeping the last one", () => {
    expect(() =>
      createCapabilityRegistry([
        { name: "commerce.checkout", registration: handler },
        { name: "commerce.checkout", registration: handler },
      ]),
    ).toThrow(/already registered/);
  });

  it("normalises the name before deciding it is a duplicate", () => {
    expect(() =>
      createCapabilityRegistry([
        { name: "commerce.checkout", registration: handler },
        { name: " Commerce.Checkout ", registration: handler },
      ]),
    ).toThrow(/already registered/);
  });

  it("still accepts a distinct set, and maps a record to entries", () => {
    const registry = createCapabilityRegistry(
      capabilityEntries({ "commerce.checkout": handler, "commerce.orders.search": handler }),
    );

    expect(registry.names()).toEqual(["commerce.checkout", "commerce.orders.search"]);
  });

  /**
   * F3: the MCP tool list is derived from the registry, so a capability's declared tool descriptor
   * is validated where the capability is registered. A malformed schema is a boot failure instead
   * of a 500 on the first `tools/list`.
   */
  it("rejects a malformed MCP tool descriptor at registration, naming the capability", () => {
    expect(() =>
      createCapabilityRegistry([
        {
          name: "commerce.orders.get",
          registration: {
            kind: "query",
            handler,
            tool: { inputSchema: { type: "array" } },
          },
        },
      ]),
    ).toThrow(/commerce\.orders\.get/);
  });

  it("rejects a descriptor whose properties or required fields are not the JSON Schema types", () => {
    const build = (inputSchema: Record<string, unknown>) => () =>
      createCapabilityRegistry([
        {
          name: "commerce.orders.get",
          registration: { kind: "query", handler, tool: { inputSchema } },
        },
      ]);
    expect(build({ type: "object", properties: [] })).toThrow(
      /capability commerce\.orders\.get: inputSchema\.properties/,
    );
    expect(build({ type: "object", required: [1] })).toThrow(
      /capability commerce\.orders\.get: inputSchema\.required/,
    );
  });

  it("keeps a declared MCP tool descriptor on the definition", () => {
    const registry = createCapabilityRegistry([
      {
        name: "commerce.orders.get",
        registration: {
          kind: "query",
          handler,
          tool: {
            description: "Read one order.",
            inputSchema: { type: "object", properties: { orderId: { type: "string" } } },
          },
        },
      },
    ]);
    expect(registry.definition("commerce.orders.get")?.tool).toEqual({
      description: "Read one order.",
      inputSchema: { type: "object", properties: { orderId: { type: "string" } } },
    });
  });

  it("resolves AR-B1 metadata defaults for existing definitions and preserves explicit values", () => {
    const registry = createCapabilityRegistry([
      { name: "alpha.query", registration: { kind: "query", handler } },
      { name: "alpha.command", registration: { kind: "command", handler } },
      {
        name: "alpha.public",
        registration: { kind: "command", handler, publicAccess: "publishable-key" },
      },
      {
        name: "alpha.declared",
        registration: {
          kind: "command",
          handler,
          effect: "propose",
          exposure: "internal",
          approval: "human",
        },
      },
      { name: "alpha.legacy", registration: handler },
    ]);

    expect(registry.definition("alpha.query")).toMatchObject({
      effect: "read",
      exposure: "external",
      approval: "none",
    });
    expect(registry.definition("alpha.command")).toMatchObject({
      effect: "apply",
      exposure: "external",
      approval: "none",
    });
    expect(registry.definition("alpha.public")).toMatchObject({
      effect: "apply",
      exposure: "public",
      approval: "none",
    });
    expect(registry.definition("alpha.declared")).toMatchObject({
      effect: "propose",
      exposure: "internal",
      approval: "human",
    });
    expect(registry.definition("alpha.legacy")).toMatchObject({
      kind: "command",
      effect: "apply",
      exposure: "external",
      approval: "none",
    });
  });

  it.each([
    ["effect", { effect: "explode" }],
    ["exposure", { exposure: "everywhere" }],
    ["approval", { approval: "never" }],
  ])("rejects an unknown %s value at registration", (field, metadata) => {
    expect(() =>
      createCapabilityRegistry([
        {
          name: "alpha.invalid",
          registration: {
            kind: "command",
            handler,
            ...(metadata as Record<string, never>),
          },
        },
      ]),
    ).toThrow(new RegExp(`capability alpha\\.invalid: unknown ${field}`));
  });

  it("combines two registries for authority derivation without making them a mutable transport catalogue", () => {
    const primary = createCapabilityRegistry(
      capabilityEntries({ "commerce.orders.search": handler }),
    );
    const secondary = createCapabilityRegistry(capabilityEntries({ "documents.read": handler }));
    const combined = combineCapabilityRegistries(primary, secondary);
    expect(combined.names()).toEqual(["commerce.orders.search", "documents.read"]);
    expect(combined.definition("documents.read")?.exposure).toBe("external");
    expect(combined.resolve("commerce.orders.search")).toBe(handler);
    expect(() => combined.register("commerce.other", handler)).toThrow(/read-only authority view/);
  });

  it("refuses a name present in both combined registries", () => {
    const primary = createCapabilityRegistry(capabilityEntries({ "alpha.read": handler }));
    const secondary = createCapabilityRegistry(capabilityEntries({ "alpha.read": handler }));
    expect(() => combineCapabilityRegistries(primary, secondary)).toThrow(/both combined/);
  });
});
