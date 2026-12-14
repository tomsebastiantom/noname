import { fetchAnalyticsAggregations, fetchAnalyticsEvents } from "../../data/analytics";
import { ADMIN_STATE } from "../admin-state";
import { actionError } from "./action-error";
import type { CatalogActionHandler } from "./types";

/** Stable code for a failure without a server message; `AnalyticsEventsAdmin` maps it to its label prop. */
export const ANALYTICS_ERROR_CODES = {
  load: "analytics.loadFailed",
} as const;

export const analyticsActions = {
  loadAnalyticsAdmin: (async (_params, setState) => {
    setState(ADMIN_STATE.analytics.loading, true);
    setState(ADMIN_STATE.analytics.error, null);
    try {
      const [events, aggregations] = await Promise.all([
        fetchAnalyticsEvents(50),
        fetchAnalyticsAggregations("eventType", 50),
      ]);
      setState(ADMIN_STATE.analytics.events, events);
      setState(ADMIN_STATE.analytics.aggregations, aggregations);
    } catch (err) {
      setState(ADMIN_STATE.analytics.error, actionError(err, ANALYTICS_ERROR_CODES.load));
      setState(ADMIN_STATE.analytics.events, []);
      setState(ADMIN_STATE.analytics.aggregations, []);
    } finally {
      setState(ADMIN_STATE.analytics.loading, false);
    }
  }) satisfies CatalogActionHandler,
};
