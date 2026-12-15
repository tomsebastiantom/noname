import {
  adminStatusPath,
  adminStatusSchema,
  capabilityPath,
  scheduleRouteTable,
} from "@noname/contracts";
import { extensionOverviewProbes } from "@noname/extensions/admin-panels";
import { z } from "zod";
import { fetchAgentDrafts, fetchAgentTasks } from "../../auth/agents";
import { loadCommsDeliveries, loadScheduledSends } from "../../auth/notifications-settings";
import { loadWebhookOutboundDeliveries } from "../../auth/webhooks-settings";
import { ApiFailureError, apiFetchDataParsed } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import {
  type AdminOverviewData,
  type OverviewItem,
  overviewAttentionItems,
  overviewDeliveryCount,
  overviewFailedCount,
  overviewProbeItem,
  overviewScheduledSends,
} from "../overview-model";
import { loadWorkflowRuns } from "../workflows/wire";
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

const FAILED_DELIVERY_STATUSES = ["failed", "bounced", "complained"] as const;
const REVIEW_DRAFT_STATUSES = ["draft", "approved"] as const;

export const overviewActions = {
  loadAdminOverview: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    try {
      const probes = extensionOverviewProbes();
      const [
        deliveries,
        scheduled,
        webhooks,
        workflows,
        awaitingTasks,
        reviewDrafts,
        schedules,
        status,
        probeResults,
      ] = await Promise.all([
        Promise.all(
          FAILED_DELIVERY_STATUSES.map((deliveryStatus) =>
            settle(() => loadCommsDeliveries({ status: deliveryStatus, limit: 100 })),
          ),
        ),
        settle(() => loadScheduledSends()),
        settle(() => loadWebhookOutboundDeliveries(100)),
        settle(() => loadWorkflowRuns({ status: "failed", limit: 100 })),
        settle(() => fetchAgentTasks("awaiting_approval")),
        Promise.all(
          REVIEW_DRAFT_STATUSES.map((draftStatus) =>
            settle(() => fetchAgentDrafts({ status: draftStatus, limit: 100 })),
          ),
        ),
        settle(() =>
          apiFetchDataParsed(scheduleRouteTable.list.path, scheduleRouteTable.list.response),
        ),
        settle(() => apiFetchDataParsed(adminStatusPath, adminStatusSchema)),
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

      let partialError = false;
      let attentionAvailable = false;
      const attention: OverviewItem[] = [];
      const mark = (state: "ok" | "unavailable" | "error") => {
        if (state === "error") partialError = true;
        if (state === "ok") attentionAvailable = true;
      };

      const deliverySummary = overviewDeliveryCount(
        deliveries.map((entry) => ({
          state: entry.state,
          rows: entry.state === "ok" ? entry.value : [],
        })),
      );
      mark(deliverySummary.state);
      if (deliverySummary.count > 0) {
        const deliveryCapped = deliveries.some(
          (entry) => entry.state === "ok" && entry.value.length >= 100,
        );
        attention.push({
          id: "deliveries_failed",
          count: deliverySummary.count,
          href: "/admin/settings/integrations",
          hasMore: deliveryCapped,
        });
      }

      if (webhooks.state === "ok") {
        mark("ok");
        const failed = overviewFailedCount(webhooks.value);
        if (failed.count > 0) {
          attention.push({
            id: "webhooks_failed",
            count: failed.count,
            href: "/admin/settings/integrations",
            hasMore: failed.hasMore,
          });
        }
      } else {
        mark(webhooks.state);
      }

      if (workflows.state === "ok") {
        mark("ok");
        if (workflows.value.total > 0) {
          attention.push({
            id: "workflow_failed",
            count: workflows.value.total,
            href: "/admin/workflows",
            hasMore: workflows.value.total > workflows.value.runs.length,
          });
        }
      } else {
        mark(workflows.state);
      }

      if (awaitingTasks.state === "ok") {
        mark("ok");
        if (awaitingTasks.value.length > 0) {
          attention.push({
            id: "agents_awaiting",
            count: awaitingTasks.value.length,
            href: "/admin/settings/agents/review",
            hasMore: false,
          });
        }
      } else {
        mark(awaitingTasks.state);
      }

      const draftStates = reviewDrafts.map((entry) => entry.state);
      const draftCount = reviewDrafts.reduce(
        (sum, entry) => sum + (entry.state === "ok" ? entry.value.length : 0),
        0,
      );
      if (draftStates.some((entry) => entry === "ok")) mark("ok");
      if (draftStates.some((entry) => entry === "error")) mark("error");
      if (draftCount > 0) {
        const draftsCapped = reviewDrafts.some(
          (entry) => entry.state === "ok" && entry.value.length >= 100,
        );
        attention.push({
          id: "agent_drafts",
          count: draftCount,
          href: "/admin/settings/agents/review",
          hasMore: draftsCapped,
        });
      }

      if (schedules.state === "ok") {
        mark("ok");
        const failedSchedules = schedules.value.schedules.filter(
          (schedule) => schedule.lastRun?.status === "failed",
        ).length;
        if (failedSchedules > 0) {
          attention.push({
            id: "schedules_failed",
            count: failedSchedules,
            href: "/admin/platform",
            hasMore: false,
          });
        }
      } else {
        mark(schedules.state);
      }

      probes.forEach((probe, index) => {
        const result = probeResults[index];
        if (!result) return;
        if (result.state === "ok") {
          mark("ok");
          attention.push(overviewProbeItem(probe, result.value));
        } else {
          mark(result.state);
        }
      });

      const scheduledState = scheduled.state;
      const data: AdminOverviewData = {
        loadedAt: Date.now(),
        attention: overviewAttentionItems(attention),
        attentionAvailable,
        partialError,
        scheduled: scheduled.state === "ok" ? overviewScheduledSends(scheduled.value) : [],
        scheduledState,
        status: status.state === "ok" ? status.value : null,
        statusState: status.state,
      };
      setState(STATE.data, data);
    } catch (cause) {
      // Building the summary itself failed (a programming error, not a refused source): surface it instead of
      // pretending the checks came back empty.
      setState(STATE.error, cause instanceof Error ? cause.message : String(cause));
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,
};
