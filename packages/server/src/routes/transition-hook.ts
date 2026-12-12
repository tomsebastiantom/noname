import type { createAnalyticsDomain } from "../domains/analytics";
import type { createAudienceDomain } from "../domains/audiences";
import type { DomainActivity } from "../domains/audiences/activity-rules";
import type { createNotificationsDomain } from "../domains/notifications";
import { parseTransitionNotify } from "../domains/notifications/transition-notify";
import type { createRuntimeDomain } from "../domains/runtime";

type StateMachineHooks = NonNullable<Parameters<typeof createRuntimeDomain>[0]["hooks"]>;
type TransitionHook = NonNullable<StateMachineHooks["onTransitionComplete"]>;

/**
 * Builds the aggregate transition hook: project the order, attribute the audience goal, record the experience outcome, then notify.
 *
 * Each step is independent — a transition that produces no paid activity skips the attribution and the event, and one with no notify instruction skips the
 * notification — so the hook reads as the pipeline it is instead of five nested conditionals inside composition. Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function createTransitionHook(deps: {
  commerceOrderProjector: (transition: Parameters<TransitionHook>[0]) => Promise<void>;
  commerceAudienceActivityProjector: (
    transition: Parameters<TransitionHook>[0],
  ) => Promise<DomainActivity | null>;
  audiences: ReturnType<typeof createAudienceDomain>;
  analytics: Awaited<ReturnType<typeof createAnalyticsDomain>>;
  notifications: ReturnType<typeof createNotificationsDomain>;
}): TransitionHook {
  return async function onTransitionComplete(transition) {
    await deps.commerceOrderProjector(transition);
    const paidActivity = await deps.commerceAudienceActivityProjector(transition);
    if (paidActivity) {
      const attribution = await deps.audiences.service.attributeTrustedGoal(paidActivity);
      if (attribution) {
        await deps.analytics.service.ingestServerEvent("experience.outcome", {
          ...attribution,
          orgId: paidActivity.orgId,
          goalEvent: paidActivity.type,
        });
      }
    }
    const notify = parseTransitionNotify(transition.params);
    if (!notify) return;
    await deps.notifications.service.notify(transition.orgId, notify);
  };
}
