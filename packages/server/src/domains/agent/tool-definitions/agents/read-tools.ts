import { PERMISSIONS, type PermissionName } from "@noname/auth";
import { flagStatusSchema, flagTypeSchema, MAX_FLAG_SEARCH_LENGTH } from "@noname/contracts";
import { z } from "zod";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import {
  AGENT_READ_ROW_CAP,
  authorizeRead,
  clampReadLimit,
  refuse,
  resolveReadWindow,
} from "../../capabilities/read-policy";
import { grantHasPermission } from "../../scope";
import { type AgentToolDefinition, defineAgentTool } from "../definition";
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

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function createReadActivityTypesDefinition(deps: AgentToolDeps, scope: AgentToolScope) {
  return defineAgentTool({
    id: "readActivityTypes",
    effect: "read" as const,
    description:
      "List the activity types this tenant registers (type, version, rule fields and the operators each field allows) — the vocabulary an audience rule must be written in",
    inputSchema: z.object({}),
    execute: async () => {
      const denied = authorizeRead(scope, PERMISSIONS.TENANT_MANAGE, "readActivityTypes");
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

export function createReadReportDatasetDefinition(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return defineAgentTool({
    id: "readReportDataset",
    effect: "read" as const,
    description:
      "Read rows from one of this tenant's declared report datasets (the same datasets the reports console exports), bounded by the dataset's own permission, filters and row cap. Call with no dataset to list them",
    inputSchema: z.object({
      dataset: z.string().trim().min(1).max(64).optional(),
      filters: z.record(z.string(), z.unknown()).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ dataset, filters, limit }) => {
      const denied = authorizeRead(scope, PERMISSIONS.REPORTS_READ, "readReportDataset");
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

export function createReadOrdersDefinition(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return defineAgentTool({
    id: "readOrders",
    effect: "read" as const,
    description:
      "Read this tenant's paid orders in a date window — the same order projection the orders console and the commerce.orders export use (payment state, fulfilment state, amount, currency)",
    inputSchema: z.object({
      from: z.string().trim().min(1).max(40).optional(),
      to: z.string().trim().min(1).max(40).optional(),
      status: z.string().trim().min(1).max(32).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ from, to, status, limit }) => {
      const denied = authorizeRead(scope, "commerce:orders_view" as PermissionName, "readOrders");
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

export function createReadDeliveriesDefinition(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return defineAgentTool({
    id: "readDeliveries",
    effect: "read" as const,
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
      const denied = authorizeRead(scope, PERMISSIONS.ANALYTICS_VIEW, "readDeliveries");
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

export function createReadReplaySessionsDefinition(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return defineAgentTool({
    id: "readReplaySessions",
    effect: "read" as const,
    description:
      "List this tenant's session-replay session ids in a date window with their identity facts (user id present, whether they identified mid-session). Never returns recorded chunk bodies",
    inputSchema: z.object({
      from: z.string().trim().min(1).max(40).optional(),
      to: z.string().trim().min(1).max(40).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ from, to, limit }) => {
      const denied = authorizeRead(scope, PERMISSIONS.SESSION_REPLAY, "readReplaySessions");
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

export function createReadFeatureFlagsDefinition(deps: AgentToolDeps, scope: AgentToolScope) {
  const orgId = scope.orgId;
  return defineAgentTool({
    id: "readFeatureFlags",
    effect: "read" as const,
    description:
      "List this tenant's feature flags with their status and default value — 'did a rollout explain this change'. Supports search, status/type filters, and reports the exact total plus truncated when the capped page is partial.",
    inputSchema: z.object({
      status: flagStatusSchema.optional(),
      type: flagTypeSchema.optional(),
      q: z.string().trim().max(MAX_FLAG_SEARCH_LENGTH).optional(),
      limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ status, type, q, limit }) => {
      const denied = authorizeRead(scope, PERMISSIONS.ANALYTICS_VIEW, "readFeatureFlags");
      if (denied) return denied;
      const flags = deps.reads?.flags;
      if (!flags) return refuse("read_port_unavailable", { port: "flags" });

      const filters = {
        ...(status !== undefined ? { status } : {}),
        ...(type !== undefined ? { type } : {}),
        ...(q !== undefined ? { q } : {}),
      };
      const wanted = clampReadLimit(limit);
      const [page, total] = await Promise.all([
        flags.listPage(orgId, filters, { limit: wanted, position: null }),
        flags.count(orgId, filters),
      ]);
      return {
        count: page.items.length,
        total,
        // The extra-row cursor is the exact per-query "more rows" signal; a separately fetched
        // total can be a different snapshot under concurrent writes.
        truncated: page.nextCursor !== null,
        flags: page.items.map((flag) => ({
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
  (deps: AgentToolDeps, scope: AgentToolScope) => AgentToolDefinition
> = {
  readActivityTypes: createReadActivityTypesDefinition,
  readReportDataset: createReadReportDatasetDefinition,
  readOrders: createReadOrdersDefinition,
  readDeliveries: createReadDeliveriesDefinition,
  readReplaySessions: createReadReplaySessionsDefinition,
  readFeatureFlags: createReadFeatureFlagsDefinition,
};
