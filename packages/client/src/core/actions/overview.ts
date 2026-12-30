import { adminOverviewPath, adminOverviewSchema, capabilityPath } from "@noname/contracts";
import { extensionOverviewProbes } from "@noname/extensions/admin-panels";
import { z } from "zod";
import { fetchAgentReviewQueueCounts, fetchAgentTasks } from "../../auth/agents";
import { ApiFailureError, apiFetchDataParsed } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import {
  type AdminOverviewData,
  mergeOverviewAttention,
  type OverviewExtraAttention,
  type OverviewItem,
  overviewProbeItem,
} from "../overview-model";
import type { CatalogActionHandler } from "./types";

const STATE = ADMIN_STATE.overview;

type Settled<T> = { state: "ok"; value: T } | { state: "unavailable" } | { state: "error" };

/**
 * Run one read and classify its failure.
 *
 * 403 is the capability/permission this session does not have and 404 is an extension capability this org does not
 * have installed: both are an honest "not available", not a broken overview. Every other failure — including a 401 —
 * is an error the operator should see and retry.
 */
async function settle<T>(read: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { state: "ok", value: await read() };
  } catch (cause) {
    if (cause instanceof ApiFailureError && (cause.status === 403 || cause.status === 404)) {
      return { state: "unavailable" };
    }
    return { state: "error" };
  }
}

/** The generic attention page shape a capability probe returns. */
const capabilityPageSchema = z.object({
  items: z.array(z.unknown()),
  nextCursor: z.string().nullable(),
});

const PROBE_PAGE = 100;

export const overviewActions = {
  loadAdminOverview: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    try {
      const probes = extensionOverviewProbes();
      const [overview, awaitingTasks, reviewCounts, probeResults] = await Promise.all([
        apiFetchDataParsed(adminOverviewPath, adminOverviewSchema),
        settle(() => fetchAgentTasks("awaiting_approval", PROBE_PAGE)),
        settle(() => fetchAgentReviewQueueCounts()),
        Promise.all(
          probes.map((probe) =>
            settle(() =>
              apiFetchDataParsed(capabilityPath(probe.capability), capabilityPageSchema, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ input: probe.input }),
              }),
            ),
          ),
        ),
      ]);

      const extras: OverviewExtraAttention[] = [];

      if (awaitingTasks.state === "ok") {
        const awaiting = awaitingTasks.value;
        extras.push({
          state: "ok",
          items:
            awaiting.items.length > 0
              ? [
                  {
                    id: "agents_awaiting",
                    count: awaiting.items.length,
                    href: "/admin/settings/agents/runs?status=awaiting_approval",
                    hasMore: awaiting.nextCursor !== null,
                  },
                ]
              : [],
        });
      } else {
        extras.push({ state: awaitingTasks.state, items: [] });
      }

      extras.push({
        state: reviewCounts.state,
        items:
          reviewCounts.state === "ok" && reviewCounts.value.actionable > 0
            ? [
                {
                  id: "agent_reviews",
                  count: reviewCounts.value.actionable,
                  href: "/admin/settings/agents/review",
                  hasMore: false,
                },
              ]
            : [],
      });

      probes.forEach((probe, index) => {
        const result = probeResults[index];
        if (!result) return;
        if (result.state === "ok") {
          extras.push({
            state: "ok",
            items: [overviewProbeItem(probe, result.value) satisfies OverviewItem],
          });
        } else {
          extras.push({ state: result.state, items: [] });
        }
      });

      const attention = mergeOverviewAttention({
        baseItems: overview.attention,
        baseState: overview.attentionState,
        basePartialError: overview.partialError,
        extras,
      });

      const data: AdminOverviewData = {
        ...overview,
        loadedAt: Date.now(),
        attention: attention.items,
        attentionState: attention.state,
        partialError: attention.partialError,
      };
      setState(STATE.data, data);
    } catch (cause) {
      // The aggregate itself failed (transport/auth/programming error): surface it instead of pretending the checks
      // came back empty.
      setState(STATE.error, cause instanceof Error ? cause.message : String(cause));
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,
};
