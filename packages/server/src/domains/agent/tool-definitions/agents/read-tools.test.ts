import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import {
  AGENT_READ_ROW_CAP,
  clampReadLimit,
  MAX_READ_WINDOW_DAYS,
  resolveReadWindow,
} from "../../capabilities/read-policy";
import {
  AGENT_TOOL_IMPLEMENTATIONS,
  type AgentToolDefinitionFactory,
  REGISTERED_AGENT_TOOL_IDS,
} from "../registry";
import {
  FIXTURE_GRANT,
  FIXTURE_ORG_ID,
  fixtureReadPorts,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";

/**
 * The shared read tools (F4 gap G2, §13 item 5). Three properties, each one of the plan's enforcement points:
 *
 * 1. **Org-scoped by construction (D9)** — no registered tool takes an `orgId` argument, so a model cannot aim a read at
 *    another tenant. This file scans every tool, not just the seven, because the rule is about the seam.
 * 2. **The row cap is the tool's** — `limit` is clamped to {@link AGENT_READ_ROW_CAP} and a date window longer than
 *    {@link MAX_READ_WINDOW_DAYS} is refused, not silently shortened.
 * 3. **Reads carry the delegator's grant** — a run reads with the permissions of the person who started it; a dataset
 *    whose declared permission the grant lacks is refused, and a run with no grant reads nothing.
 */

/**
 * Look up one tool factory.
 *
 * A named helper rather than an index expression: the catalogue is a `Record<string, ...>`, so an unguarded lookup is
 * `possibly undefined` under this repo's strict indexing, and a typo in a tool id would fail as "cannot read properties
 * of undefined" instead of naming the id.
 */
function toolFactory(id: string): AgentToolDefinitionFactory {
  const factory = AGENT_TOOL_IMPLEMENTATIONS[id];
  if (!factory) throw new Error(`no implementation for tool ${id}`);
  return factory;
}
function execute(
  deps: ReturnType<typeof fixtureToolDeps>,
  id: string,
  args: Record<string, unknown>,
) {
  const scope = fixtureToolScope();
  const tool = toolFactory(id)(deps, scope);
  // Neutral definitions expose `execute(args)`; the read tools ignore options.
  const runnable = tool as { execute?: (a: unknown, o: unknown) => Promise<unknown> };
  if (!runnable.execute) throw new Error(`tool ${id} has no execute`);
  return runnable.execute(args, {} as never);
}

/** The zod shape's keys, or null when the tool declares none (a tool with no inputs, e.g. readActivityTypes). */
function inputKeys(tool: unknown): string[] | null {
  const schema = (tool as { inputSchema?: { shape?: Record<string, unknown> } }).inputSchema;
  if (!schema || typeof schema !== "object" || !schema.shape) return null;
  return Object.keys(schema.shape);
}

describe("every agent tool is org-scoped by construction (D9)", () => {
  it("has no orgId in any input schema", () => {
    const offenders: string[] = [];
    for (const id of REGISTERED_AGENT_TOOL_IDS) {
      const tool = toolFactory(id)(fixtureToolDeps(), fixtureToolScope());
      for (const key of inputKeys(tool) ?? []) {
        if (/^org_?id$/i.test(key)) offenders.push(`${id}.${key}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("readContentInventory", () => {
  const entry = {
    id: "content-1",
    orgId: FIXTURE_ORG_ID,
    type: "page",
    key: "about",
    status: "draft",
    segment: null,
    collectionId: null,
    version: 1,
    baseVersion: null,
    environment: "live" as const,
    data: { title: { "en-US": "About", "fr-CA": "À propos" } },
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-02T00:00:00.000Z"),
  };

  it("reports the locales each entry carries and which are missing", async () => {
    const deps = fixtureToolDeps({
      content: {
        findByType: async () => [entry],
        search: async () => [entry],
      } as never,
      documents: {
        getTenantSettings: async () => ({
          locales: ["en-US", "fr-CA"],
          defaultLocale: "en-US",
        }),
        findContentTypeByName: async () => null,
      } as never,
    });
    const result = (await execute(deps, "readContentInventory", {
      type: "page",
      locale: "de-DE",
    })) as Record<string, unknown>;

    // A locale the tenant does not enable is named, not silently an empty result.
    expect(result).toMatchObject({ allowed: false, reason: "locale_not_enabled" });

    const withoutFilter = (await execute(deps, "readContentInventory", {
      type: "page",
    })) as { entries: Array<{ locales: string[] }>; enabledLocales: string[] };
    expect(withoutFilter.entries[0]?.locales).toEqual(["en-US", "fr-CA"]);
    expect(withoutFilter.enabledLocales).toEqual(["en-US", "fr-CA"]);
  });

  it("refuses without the delegator's grant, and refuses a grant that lacks content write", async () => {
    const deps = fixtureToolDeps({ content: { findByType: async () => [] } as never });
    // A run with no grant at all (an internal/scheduled run): it has no reader behind it, so it reads nothing.
    const noGrantScope = fixtureToolScope();
    const noGrantTool = toolFactory("readContentInventory")(deps, {
      ...noGrantScope,
      runContext: noGrantScope.runContext
        ? { ...noGrantScope.runContext, actorGrant: undefined }
        : null,
    });
    const noGrant = (await (
      noGrantTool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute({ type: "page" }, {} as never)) as Record<string, unknown>;
    expect(noGrant).toMatchObject({ allowed: false, reason: "missing_actor_grant" });

    const scope = fixtureToolScope();
    const tool = toolFactory("readContentInventory")(deps, {
      ...scope,
      runContext: {
        ...scope.runContext!,
        actorGrant: { permissions: [PERMISSIONS.ANALYTICS_VIEW] },
      },
    });
    const refused = (await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute({ type: "page" }, {} as never)) as Record<string, unknown>;
    expect(refused).toMatchObject({
      allowed: false,
      reason: "forbidden",
      permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    });
  });
});

describe("readReportDataset", () => {
  it("lists the declared datasets when asked for none", async () => {
    const result = (await execute(fixtureToolDeps(), "readReportDataset", {})) as {
      datasets: unknown[];
    };
    expect(Array.isArray(result.datasets)).toBe(true);
  });

  it("refuses an unknown dataset and a dataset whose permission the grant lacks", async () => {
    const deps = fixtureToolDeps({
      reads: fixtureReadPorts({
        datasets: () => ({
          list: () => [],
          get: (key: string) =>
            key === "forms.submissions"
              ? {
                  key,
                  title: "Form submissions",
                  permission: "content:draft_write" as never,
                  pii: "high",
                  maxRows: 10_000,
                  async resolve() {
                    return { dataset: key, filters: {}, range: {}, columns: [], timezone: "UTC" };
                  },
                  async rows() {
                    return { headers: [], rows: [] };
                  },
                }
              : undefined,
        }),
      }),
    });
    expect(await execute(deps, "readReportDataset", { dataset: "nope" })).toMatchObject({
      allowed: false,
      reason: "unknown_dataset",
    });

    const scope = fixtureToolScope();
    const tool = toolFactory("readReportDataset")(deps, {
      ...scope,
      runContext: { ...scope.runContext!, actorGrant: { permissions: [] } },
    });
    const refused = (await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute({ dataset: "commerce.orders" }, {} as never)) as Record<string, unknown>;
    // `commerce:orders_view` is a *vertical* key: a grant with no vertical permissions cannot satisfy it.
    expect(refused).toMatchObject({ allowed: false, reason: "forbidden" });
  });

  it("rethows a broken read and never turns a driver message into a refusal (P2 T6)", async () => {
    // A driver failure is not "your filters were refused": it used to be answered as `dataset_refused` with the
    // driver's own message, which told the model to narrow a query that never ran and echoed SQL detail into context.
    const driverError = Object.assign(
      new Error('relation "orders" does not exist (SQLSTATE 42P01)'),
      { code: "42P01" },
    );
    const broken = fixtureToolDeps({
      reads: fixtureReadPorts({
        datasets: () => ({
          list: () => [],
          get: () => ({
            key: "commerce.orders",
            title: "Orders",
            permission: "commerce:orders_view" as never,
            pii: "low",
            maxRows: 25_000,
            async resolve() {
              throw driverError;
            },
            async rows() {
              return { headers: [], rows: [] };
            },
          }),
        }),
      }),
    });
    await expect(
      execute(broken, "readReportDataset", { dataset: "commerce.orders" }),
    ).rejects.toThrow(/42P01/);

    // The one error the model *can* act on is the domain's own ValidationError, and its message is ours, not a driver's.
    const refusing = fixtureToolDeps({
      reads: fixtureReadPorts({
        datasets: () => ({
          list: () => [],
          get: () => ({
            key: "commerce.orders",
            title: "Orders",
            permission: "commerce:orders_view" as never,
            pii: "low",
            maxRows: 25_000,
            async resolve() {
              throw new ValidationError("dataset.filters", "from must be before to");
            },
            async rows() {
              return { headers: [], rows: [] };
            },
          }),
        }),
      }),
    });
    const refused = (await execute(refusing, "readReportDataset", {
      dataset: "commerce.orders",
    })) as Record<string, unknown>;
    expect(refused).toMatchObject({
      allowed: false,
      reason: "dataset_refused",
      dataset: "commerce.orders",
    });
    expect(String(refused.message)).toContain("from must be before to");
  });

  it("clamps the row page to the tool cap and says whether more rows exist", async () => {
    const rows = Array.from({ length: 300 }, (_, index) => [`order-${index}`]);
    const deps = fixtureToolDeps({
      reads: fixtureReadPorts({
        datasets: () => ({
          list: () => [],
          get: () => ({
            key: "commerce.orders",
            title: "Orders",
            permission: "commerce:orders_view" as never,
            pii: "low",
            maxRows: 25_000,
            async resolve() {
              return {
                dataset: "commerce.orders",
                filters: {},
                range: {},
                columns: [],
                timezone: "UTC",
              };
            },
            async rows() {
              return { headers: ["order_ref"], rows };
            },
          }),
        }),
      }),
    });
    const result = (await execute(deps, "readReportDataset", {
      dataset: "commerce.orders",
      limit: AGENT_READ_ROW_CAP,
    })) as { rows: unknown[][]; truncated: boolean; count: number };
    expect(result.count).toBe(AGENT_READ_ROW_CAP);
    expect(result.truncated).toBe(true);
  });
});

describe("readOrders / readDeliveries / readReplaySessions", () => {
  it("returns the order projection inside the clamped window", async () => {
    const result = (await execute(fixtureToolDeps(), "readOrders", {})) as { orders: unknown[] };
    expect(result.orders).toHaveLength(1);
  });

  it("refuses a window longer than the cap instead of silently shortening it", async () => {
    const result = (await execute(fixtureToolDeps(), "readOrders", {
      from: "2020-01-01T00:00:00.000Z",
      to: "2026-01-01T00:00:00.000Z",
    })) as Record<string, unknown>;
    expect(result).toMatchObject({ allowed: false, reason: "invalid_window" });
    expect(String(result.message)).toContain(String(MAX_READ_WINDOW_DAYS));
  });

  it("returns deliveries and replay session identities without chunk bodies", async () => {
    expect(
      (await execute(fixtureToolDeps(), "readDeliveries", {})) as { deliveries: unknown[] },
    ).toMatchObject({ deliveries: [expect.objectContaining({ channel: "email" })] });
    const replay = (await execute(fixtureToolDeps(), "readReplaySessions", {})) as {
      sessions: Array<Record<string, unknown>>;
    };
    expect(replay.sessions).toEqual([
      { sessionId: "session-1", userId: "user-1", identifiedMidSession: false },
    ]);
    expect(JSON.stringify(replay)).not.toContain("chunk");
  });

  it("refuses replay reads without the session-replay permission", async () => {
    const scope = fixtureToolScope();
    const tool = toolFactory("readReplaySessions")(fixtureToolDeps(), {
      ...scope,
      runContext: { ...scope.runContext!, actorGrant: { permissions: [] } },
    });
    const refused = (await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute({}, {} as never)) as Record<string, unknown>;
    expect(refused).toMatchObject({ allowed: false, reason: "forbidden" });
  });

  it("returns feature flags with their rollout state", async () => {
    const result = (await execute(fixtureToolDeps(), "readFeatureFlags", {})) as {
      flags: Array<{ key: string; status: string }>;
    };
    expect(result.flags[0]).toMatchObject({ key: "new-checkout", status: "active" });
  });

  it("returns an explicit total/truncated signal and forwards search filters", async () => {
    const rows = Array.from({ length: AGENT_READ_ROW_CAP }, (_, index) => ({
      id: `flag-${index}`,
      orgId: FIXTURE_ORG_ID,
      key: `checkout_${index}`,
      type: "boolean" as const,
      description: "Checkout rollout",
      defaultValue: false,
      targeting: [],
      status: "active" as const,
      schemaId: null,
      variantId: null,
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
      updatedAt: new Date("2026-11-02T00:00:00.000Z"),
    }));
    const listPage = vi.fn(async () => ({ items: rows, nextCursor: "more" }));
    const count = vi.fn(async () => 350);
    const deps = fixtureToolDeps({
      reads: {
        ...fixtureReadPorts(),
        flags: { listPage, count },
      },
    });

    const tool = toolFactory("readFeatureFlags")(deps, fixtureToolScope());
    const validated = tool.inputSchema.parse({
      q: "  checkout  ",
      status: "active",
      limit: AGENT_READ_ROW_CAP,
    });
    const result = (await tool.execute(validated, {} as never)) as {
      count: number;
      total: number;
      truncated: boolean;
      flags: unknown[];
    };

    expect(result.count).toBe(AGENT_READ_ROW_CAP);
    expect(result.total).toBe(350);
    expect(result.truncated).toBe(true);
    expect(result.flags).toHaveLength(AGENT_READ_ROW_CAP);
    expect(listPage).toHaveBeenCalledWith(
      FIXTURE_ORG_ID,
      { q: "checkout", status: "active" },
      { limit: AGENT_READ_ROW_CAP, position: null },
    );
    expect(count).toHaveBeenCalledWith(FIXTURE_ORG_ID, { q: "checkout", status: "active" });
  });

  it("derives truncated from the page cursor, not a separately fetched total", async () => {
    const rows = Array.from({ length: 2 }, (_, index) => ({
      id: `flag-${index}`,
      orgId: FIXTURE_ORG_ID,
      key: `checkout_${index}`,
      type: "boolean" as const,
      description: "Checkout rollout",
      defaultValue: false,
      targeting: [],
      status: "active" as const,
      schemaId: null,
      variantId: null,
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
      updatedAt: new Date("2026-11-02T00:00:00.000Z"),
    }));
    const listPage = vi.fn(async () => ({ items: rows, nextCursor: null }));
    const count = vi.fn(async () => 999);
    const deps = fixtureToolDeps({
      reads: { ...fixtureReadPorts(), flags: { listPage, count } },
    });

    const result = (await execute(deps, "readFeatureFlags", { limit: 99 })) as {
      truncated: boolean;
    };

    expect(result.truncated).toBe(false);
  });
});

describe("read tools' shared limits", () => {
  it("clamps a requested limit to the cap and defaults to a page, never to everything", () => {
    expect(clampReadLimit(undefined)).toBe(25);
    expect(clampReadLimit(1_000)).toBe(AGENT_READ_ROW_CAP);
    expect(clampReadLimit(0)).toBe(1);
  });

  it("resolves a bounded window and refuses an inverted one", () => {
    const now = new Date("2026-12-09T00:00:00.000Z");
    const window = resolveReadWindow(undefined, undefined, now);
    expect(window.to).toEqual(now);
    expect(window.to.getTime() - window.from.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    expect(() =>
      resolveReadWindow("2026-12-09T00:00:00.000Z", "2026-12-01T00:00:00.000Z", now),
    ).toThrow();
  });

  it("rejects a limit above the cap at the schema boundary as well", () => {
    const tool = toolFactory("readOrders")(fixtureToolDeps(), fixtureToolScope());
    const schema = (tool as { inputSchema: { safeParse: (v: unknown) => { success: boolean } } })
      .inputSchema;
    expect(schema.safeParse({ limit: AGENT_READ_ROW_CAP + 1 }).success).toBe(false);
    expect(schema.safeParse({ limit: 10 }).success).toBe(true);
  });
});

describe("the fixture grant", () => {
  it("carries both vocabularies, so the vertical reads are satisfiable", () => {
    expect(FIXTURE_GRANT.permissions).toContain(PERMISSIONS.REPORTS_READ);
    expect(FIXTURE_GRANT.verticalPermissions).toContain("commerce:orders_view");
  });
});
