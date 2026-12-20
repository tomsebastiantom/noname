import type { ToolsInput } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { PERMISSIONS, type PermissionName } from "@noname/auth";
import { z } from "zod";
import { ValidationError } from "../../../../../kernel/errors/domain-error";
import type { CapabilityDeclaration } from "../../../../capabilities";
import { agentCapabilityDeclaration } from "../../../capabilities/declaration";
import { grantHasPermission } from "../../scope";
import type { AgentToolDeps, AgentToolScope } from "../registry";

/**
 * The seven shared read tools (F4 gap G2, §13 item 5) — the analyst/ops/audience agents' eyes.
 *
 * Three rules hold for every one of them, and each is a drift test rather than a comment:
 *
 * 1. **Org-scoped by construction (D9).** `orgId` comes from the run context, never from a tool argument. No input
 *    schema here has an `orgId` field, and `agent-tool-org-scoping.test.ts` scans every registered tool's schema to
 *    keep it that way — an id from another tenant resolves to "not found", which is also the only existence answer.
 * 2. **The row cap is the tool's, not the model's.** A read tool with an unbounded `limit` lets an analyst run scan a
 *    tenant's whole order history; every one here clamps to {@link AGENT_READ_ROW_CAP} and to the dataset's declared
 *    `maxRows` where a dataset is the source.
 * 3. **Reads carry the delegator's permissions (least privilege).** A run reads with the grant of the person who
 *    started it: the task route records that grant, and a dataset/domain the delegator could not read through the
 *    console is refused here rather than exported through an agent. No grant at all → refuse (fail closed).
 */

/** The hard ceiling on rows any single read tool returns, whatever the model asks for. */
export const AGENT_READ_ROW_CAP = 100;

/** The window a windowed read defaults to when the model names none: recent enough to be useful, bounded by design. */
export const DEFAULT_READ_WINDOW_DAYS = 7;

/** A read may not ask for more than this window, so one call cannot become a table scan. */
export const MAX_READ_WINDOW_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clamp the model's `limit` to the tool's cap. Absent means the default page, not "everything". */
export function clampReadLimit(
  requested: number | undefined,
  ceiling = AGENT_READ_ROW_CAP,
): number {
  if (requested === undefined) return Math.min(25, ceiling);
  return Math.max(1, Math.min(requested, ceiling));
}

/**
 * Resolve a `{from, to}` window: default the last week, refuse a window longer than {@link MAX_READ_WINDOW_DAYS}.
 *
 * A refusal (rather than a silent clamp) because a silently narrowed window is a wrong answer the model cannot see:
 * it would report "no orders in the last quarter" from a query that only ever looked at 90 days.
 */
export function resolveReadWindow(
  from: string | undefined,
  to: string | undefined,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const end = to ? new Date(to) : now;
  if (Number.isNaN(end.getTime()))
    throw new ValidationError("window.to", "is not a valid ISO date");
  const start = from ? new Date(from) : new Date(end.getTime() - DEFAULT_READ_WINDOW_DAYS * DAY_MS);
  if (Number.isNaN(start.getTime()))
    throw new ValidationError("window.from", "is not a valid ISO date");
  if (start > end) throw new ValidationError("window", "from must be before to");
  if (end.getTime() - start.getTime() > MAX_READ_WINDOW_DAYS * DAY_MS) {
    throw new ValidationError("window", `may span at most ${MAX_READ_WINDOW_DAYS} days`);
  }
  return { from: start, to: end };
}

/** The permission a read needs, checked against the run's delegating grant. */
function refuse(...reasons: [string, Record<string, unknown>?]) {
  const [reason, extra] = reasons;
  return { allowed: false, reason, ...(extra ?? {}) };
}

/**
 * The delegator's grant, or null when the run has none (an internal/scheduled run).
 *
 * Returning the refusal object here keeps every tool's failure shape identical — a model reading `allowed:false`
 * learns "not permitted", not "call again with a different argument".
 */
function authorize(
  scope: Pick<AgentToolScope, "runContext">,
  permission: PermissionName,
  tool: string,
): Record<string, unknown> | null {
  const grant = scope.runContext?.actorGrant;
  if (!grant) {
    return refuse("missing_actor_grant", { tool, permission });
  }
  if (!grantHasPermission(grant, permission)) {
    return refuse("forbidden", { tool, permission });
  }
  return null;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** The tenant locales, read once per inventory call: what "missing the target locale" is measured against. */
async function tenantLocales(
  deps: Pick<AgentToolDeps, "documents">,
  orgId: string,
): Promise<string[]> {
  const settings = await deps.documents.getTenantSettings(orgId);
  return settings?.locales ?? ["en-US"];
}

/** Which locales one content entry actually carries, across its localizable fields. */
function localesIn(data: Record<string, unknown>): string[] {
  const locales = new Set<string>();
  for (const value of Object.values(data)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        if (/^[a-z]{2}(?:-[A-Z]{2})?$/.test(key)) locales.add(key);
      }
    }
  }
  return [...locales].sort();
}

/**
 * AR-B2: the capability contract for the old `readContentInventory` tool.
 *
 * The capability is registered only in the run-local agent catalogue (exposure `internal`);
 * the handler keeps the actor-grant check and the row/locale caps of the original tool.
 */
export const READ_CONTENT_INVENTORY_CAPABILITY = {
  name: "documents.content.inventory",
  kind: "query",
  permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
  effect: "read",
  exposure: "internal",
  approval: "none",
  description:
    "List this tenant's content entries of one type (ids, keys, status, locales), optionally filtered by a text query, so you can see what exists and which locale is missing",
} as const;

export const readContentInventoryInput = z.object({
  type: z.string().trim().min(1).max(64),
  query: z.string().trim().min(1).max(200).optional(),
  locale: z.string().trim().min(1).max(16).optional(),
  limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
});

export function createReadContentInventoryHandler(
  deps: Pick<AgentToolDeps, "content" | "documents">,
  scope: Pick<AgentToolScope, "orgId" | "runContext">,
) {
  const orgId = scope.orgId;
  return async (raw: unknown) => {
    const { type, query, locale, limit } = readContentInventoryInput.parse(raw);
    const denied = authorize(scope, PERMISSIONS.CONTENT_DRAFT_WRITE, "readContentInventory");
    if (denied) return denied;

    const [entries, locales] = await Promise.all([
      query
        ? deps.content.search(orgId, type, query)
        : deps.content.findByType(orgId, type, { limit: clampReadLimit(limit) }),
      // `locale` only changes which entries are reported as missing it; a locale the tenant disabled is a mistake
      // worth naming, not a silently empty list.
      tenantLocales(deps, orgId),
    ]);
    if (locale && !locales.includes(locale)) {
      return refuse("locale_not_enabled", { locale, enabledLocales: locales });
    }

    const clamped = clampReadLimit(limit);
    const rows = entries.slice(0, clamped).map((entry) => {
      const present = localesIn(entry.data);
      return {
        id: entry.id,
        key: entry.key,
        type: entry.type,
        status: entry.status,
        segment: entry.segment,
        locales: present,
        ...(locale ? { hasLocale: present.includes(locale) } : {}),
        updatedAt: entry.updatedAt.toISOString(),
      };
    });

    return {
      found: rows.length > 0,
      type,
      count: rows.length,
      truncated: entries.length > rows.length,
      enabledLocales: locales,
      entries: rows,
    };
  };
}

export function createReadContentInventoryCapability(
  deps: Pick<AgentToolDeps, "content" | "documents">,
  scope: Pick<AgentToolScope, "orgId" | "runContext">,
): CapabilityDeclaration {
  const handler = createReadContentInventoryHandler(deps, scope);
  return agentCapabilityDeclaration(
    READ_CONTENT_INVENTORY_CAPABILITY,
    readContentInventoryInput,
    (input) => handler(input),
  );
}

export function createReadActivityTypesTool(deps: AgentToolDeps, scope: AgentToolScope) {
  return createTool({
    id: "readActivityTypes",
    description:
      "List the activity types this tenant registers (type, version, rule fields and the operators each field allows) — the vocabulary an audience rule must be written in",
    inputSchema: z.object({}),
    execute: async () => {
      const denied = authorize(scope, PERMISSIONS.TENANT_MANAGE, "readActivityTypes");
      if (denied) return denied;
      const activityTypes = deps.reads?.activityTypes;
      if (!activityTypes) return refuse("read_port_unavailable", { port: "activityTypes" });
      const registered = activityTypes.list().map((entry) => ({
        type: entry.type,
        version: entry.version,
        description: entry.description ?? null,
        fields: Object.entries(entry.fields).map(([key, field]) => ({
          key,
          type: field.type,
          operators: [...field.operators],
        })),
      }));
      return { count: registered.length, activityTypes: registered };
    },
  });
}

export function createReadReportDatasetTool(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return createTool({
    id: "readReportDataset",
    description:
      "Read rows from one of this tenant's declared report datasets (the same datasets the reports console exports), bounded by the dataset's own permission, filters and row cap. Call with no dataset to list them",
    inputSchema: z.object({
      dataset: z.string().trim().min(1).max(64).optional(),
      filters: z.record(z.string(), z.unknown()).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ dataset, filters, limit }) => {
      const denied = authorize(scope, PERMISSIONS.REPORTS_READ, "readReportDataset");
      if (denied) return denied;
      const registry = deps.reads?.datasets();
      if (!registry) return refuse("read_port_unavailable", { port: "datasets" });

      if (!dataset) {
        return {
          datasets: registry.list().map((entry) => ({
            key: entry.key,
            title: entry.title,
            pii: entry.pii,
            maxRows: entry.maxRows,
          })),
        };
      }

      const declaration = registry.get(dataset);
      if (!declaration) return refuse("unknown_dataset", { dataset });
      // The dataset's own permission is checked per call (F4 §13 item 5): the registry names it from both
      // vocabularies, and the delegator's grant is read with the same rule the console uses.
      if (!grantHasPermission(scope.runContext?.actorGrant, declaration.permission)) {
        return refuse("forbidden", { dataset, permission: declaration.permission });
      }

      const ceiling = Math.min(AGENT_READ_ROW_CAP, declaration.maxRows);
      const wanted = clampReadLimit(limit, ceiling);
      try {
        const spec = await declaration.resolve(orgId, filters);
        // `+ 1` distinguishes "exactly the page" from "more rows exist", which a bare limit cannot.
        const page = await declaration.rows(orgId, spec, wanted + 1);
        return {
          dataset: declaration.key,
          title: declaration.title,
          pii: declaration.pii,
          headers: page.headers,
          rows: page.rows.slice(0, wanted),
          count: Math.min(page.rows.length, wanted),
          truncated: page.rows.length > wanted,
          spec: spec.filters,
        };
      } catch (error) {
        // A dataset refusing its filters is information for the model (it must ask for a narrower range), so a
        // `ValidationError` from the domain becomes `dataset_refused` — and nothing else does. A driver, network or
        // programming error used to be flattened into that same refusal *with the driver's message*, which told the
        // model "your filters were refused" when the read was simply broken, and echoed schema/SQL detail into the
        // model's context. It propagates instead: a failed read is a failed run, not an answer.
        if (!(error instanceof ValidationError)) throw error;
        return refuse("dataset_refused", { dataset, message: error.message });
      }
    },
  });
}

export function createReadOrdersTool(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return createTool({
    id: "readOrders",
    description:
      "Read this tenant's paid orders in a date window — the same order projection the orders console and the commerce.orders export use (payment state, fulfilment state, amount, currency)",
    inputSchema: z.object({
      from: z.string().trim().min(1).max(40).optional(),
      to: z.string().trim().min(1).max(40).optional(),
      status: z.string().trim().min(1).max(32).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ from, to, status, limit }) => {
      const denied = authorize(scope, "commerce:orders_view" as PermissionName, "readOrders");
      if (denied) return denied;
      const source = deps.reads?.orders;
      if (!source) return refuse("read_port_unavailable", { port: "orders" });

      let window: { from: Date; to: Date };
      try {
        window = resolveReadWindow(from, to);
      } catch (error) {
        return refuse("invalid_window", { message: (error as Error).message });
      }
      const wanted = clampReadLimit(limit);
      const rows = await source.rows({
        orgId,
        from: window.from,
        to: window.to,
        limit: wanted + 1,
      });
      const filtered = status
        ? rows.filter((row) => row.paymentStatus === status || row.fulfillmentStatus === status)
        : rows;
      return {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        count: Math.min(filtered.length, wanted),
        truncated: filtered.length > wanted,
        orders: filtered.slice(0, wanted).map((row) => ({
          orderRef: row.orderRef,
          occurredAt: row.occurredAt.toISOString(),
          paymentRef: row.paymentRef,
          paymentStatus: row.paymentStatus,
          fulfillmentStatus: row.fulfillmentStatus,
          amountMinor: row.amountMinor,
          currency: row.currency,
          minorUnitExponent: row.minorUnitExponent,
          lineItemCount: row.lineItemCount,
        })),
      };
    },
  });
}

export function createReadDeliveriesTool(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return createTool({
    id: "readDeliveries",
    description:
      "Read this tenant's comms deliveries in a date window (channel, provider, purpose, status, attempt count, when queued/sent) — what was sent, and what happened to it",
    inputSchema: z.object({
      from: z.string().trim().min(1).max(40).optional(),
      to: z.string().trim().min(1).max(40).optional(),
      channel: z.string().trim().min(1).max(32).optional(),
      status: z.string().trim().min(1).max(32).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ from, to, channel, status, limit }) => {
      const denied = authorize(scope, PERMISSIONS.ANALYTICS_VIEW, "readDeliveries");
      if (denied) return denied;
      const source = deps.reads?.deliveries;
      if (!source) return refuse("read_port_unavailable", { port: "deliveries" });

      let window: { from: Date; to: Date };
      try {
        window = resolveReadWindow(from, to);
      } catch (error) {
        return refuse("invalid_window", { message: (error as Error).message });
      }
      const wanted = clampReadLimit(limit);
      const rows = await source.rows({
        orgId,
        from: window.from,
        to: window.to,
        channel: channel ?? null,
        status: status ?? null,
        limit: wanted + 1,
      });
      return {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        count: Math.min(rows.length, wanted),
        truncated: rows.length > wanted,
        deliveries: rows.slice(0, wanted).map((row) => ({
          id: row.id,
          createdAt: row.createdAt.toISOString(),
          channel: row.channel,
          provider: row.provider,
          purpose: row.purpose,
          status: row.status,
          trigger: row.trigger,
          attemptCount: row.attemptCount,
          queuedAt: iso(row.queuedAt),
          sentAt: iso(row.sentAt),
        })),
      };
    },
  });
}

export function createReadReplaySessionsTool(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return createTool({
    id: "readReplaySessions",
    description:
      "List this tenant's session-replay session ids in a date window with their identity facts (user id present, whether they identified mid-session). Never returns recorded chunk bodies",
    inputSchema: z.object({
      from: z.string().trim().min(1).max(40).optional(),
      to: z.string().trim().min(1).max(40).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ from, to, limit }) => {
      const denied = authorize(scope, PERMISSIONS.SESSION_REPLAY, "readReplaySessions");
      if (denied) return denied;

      let window: { from: Date; to: Date };
      try {
        window = resolveReadWindow(from, to);
      } catch (error) {
        return refuse("invalid_window", { message: (error as Error).message });
      }
      const wanted = clampReadLimit(limit);
      const sessionRefs = await deps.analytics.listReplaySessionRefs(orgId, {
        limit: wanted,
        from: window.from,
        to: window.to,
      });
      const sessionIds = sessionRefs.map((ref) => ref.sessionId);
      const identities = await deps.analytics.loadReplaySessionIdentities(orgId, sessionIds);
      return {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        count: sessionIds.length,
        sessions: sessionIds.map((sessionId) => ({
          sessionId,
          userId: identities[sessionId]?.userId ?? null,
          identifiedMidSession: identities[sessionId]?.identifiedMidSession ?? false,
        })),
      };
    },
  });
}

export function createReadFeatureFlagsTool(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return createTool({
    id: "readFeatureFlags",
    description:
      "List this tenant's feature flags with their status and default value — 'did a rollout explain this change'",
    inputSchema: z.object({
      status: z.enum(["active", "inactive", "archived"]).optional(),
      type: z.string().trim().min(1).max(32).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ status, type, limit }) => {
      const denied = authorize(scope, PERMISSIONS.ANALYTICS_VIEW, "readFeatureFlags");
      if (denied) return denied;
      const flags = deps.reads?.flags;
      if (!flags) return refuse("read_port_unavailable", { port: "flags" });

      const rows = (
        await flags.list(orgId, {
          ...(status ? { status } : {}),
          ...(type ? { type: type as never } : {}),
        })
      ).slice(0, clampReadLimit(limit));
      return {
        count: rows.length,
        flags: rows.map((flag) => ({
          key: flag.key,
          type: flag.type,
          description: flag.description,
          status: flag.status,
          defaultValue: flag.defaultValue,
          updatedAt: flag.updatedAt.toISOString(),
        })),
      };
    },
  });
}

/**
 * The direct read-tool ids in the order the catalogue's agent entries name them.
 *
 * `readContentInventory` is no longer here: AR-B2 made it a capability definition
 * (`createReadContentInventoryCapability`) whose derived tool is registered in the module
 * explicitly, so the shared read module still offers it to every run.
 */
export const READ_TOOL_IDS = [
  "readActivityTypes",
  "readReportDataset",
  "readOrders",
  "readDeliveries",
  "readReplaySessions",
  "readFeatureFlags",
] as const;

export type ReadToolId = (typeof READ_TOOL_IDS)[number];

/** The tool factories, keyed by id, so the registry and the fixtures read the same list. */
export const READ_TOOLS: Record<
  ReadToolId,
  (deps: AgentToolDeps, scope: AgentToolScope) => ToolsInput[string]
> = {
  readActivityTypes: createReadActivityTypesTool,
  readReportDataset: createReadReportDatasetTool,
  readOrders: createReadOrdersTool,
  readDeliveries: createReadDeliveriesTool,
  readReplaySessions: createReadReplaySessionsTool,
  readFeatureFlags: createReadFeatureFlagsTool,
};
