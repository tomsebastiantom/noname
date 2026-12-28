import { adminOverviewPath, adminOverviewSchema } from "@noname/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchAgentReviewQueue } from "../../auth/agents";
import { apiFetchDataParsed } from "../../lib/api";

const AGENTS_PATH = "/admin/settings/agents";
const INTEGRATIONS_PATH = "/admin/settings/integrations";

type NavLinks = ReadonlyArray<{ href: string }>;

export interface AdminWorkQueueCounts {
  /** Positive counts keyed by their sidebar href; absent when there is no actionable work. */
  badges: Record<string, number>;
  /**
   * Actionable review requests for the top-bar Needs review entry: requests this viewer can
   * advance now (needs my review or ready to apply), never waiting-on-others or resolved rows.
   */
  reviewCount: number;
}

/**
 * Actionable sidebar counts for the two work queues the owner selected: the agent review queue and
 * failed deliveries. A count is only returned when the matching route is in this caller's manifest
 * (permission-projected) and the read itself succeeded; background failures never invent a zero or
 * a badge. The values come from real queue endpoints, not from unread notifications.
 *
 * The review queue is also reachable from the top-bar entry even when it is not a sidebar link:
 * `reviewHref` is the projected manifest route (null when the caller has no destination). One
 * queue read feeds both the sidebar badge and the top-bar count so they cannot drift.
 */
export function adminWorkQueueHrefs(links: NavLinks): {
  agentsHref: string | null;
  integrationsHref: string | null;
} {
  let agentsHref: string | null = null;
  let integrationsHref: string | null = null;
  for (const link of links) {
    if (link.href === AGENTS_PATH) agentsHref = link.href;
    if (link.href === INTEGRATIONS_PATH) integrationsHref = link.href;
  }
  return { agentsHref, integrationsHref };
}

export function useAdminWorkQueueCounts(
  links: NavLinks,
  refreshKey: string,
  reviewHref: string | null = null,
  /**
   * The shared `agentReview.counts.actionable` value while the review queue is loaded. Queue
   * actions update that state, so observing it keeps the top-bar entry and Agents badge in step
   * without waiting for a focus or route change.
   */
  sharedReviewCount?: number,
): AdminWorkQueueCounts {
  const { agentsHref, integrationsHref } = adminWorkQueueHrefs(links);
  const [badges, setBadges] = useState<Record<string, number>>({});
  const [reviewCount, setReviewCount] = useState(0);
  const requestRef = useRef(0);
  const sharedGenerationRef = useRef(0);
  const lastRefreshKeyRef = useRef(refreshKey);

  const load = useCallback(() => {
    if (!agentsHref && !integrationsHref && !reviewHref) {
      setBadges({});
      setReviewCount(0);
      return;
    }
    const request = ++requestRef.current;
    const sharedGeneration = sharedGenerationRef.current;
    void (async () => {
      type Outcome = { count: number | null };
      const read = async (loadCount: () => Promise<number>): Promise<Outcome> => {
        try {
          return { count: await loadCount() };
        } catch {
          return { count: null };
        }
      };
      const queueRead =
        agentsHref || reviewHref
          ? read(async () => (await fetchAgentReviewQueue()).counts.actionable)
          : Promise.resolve(null);
      const integrationsRead = integrationsHref
        ? read(async () => {
            const overview = await apiFetchDataParsed(adminOverviewPath, adminOverviewSchema);
            return overview.attention
              .filter((item) => item.id === "deliveries_failed")
              .reduce((sum, item) => sum + item.count, 0);
          })
        : Promise.resolve(null);
      const [queueOutcome, integrationsOutcome] = await Promise.all([queueRead, integrationsRead]);
      if (request !== requestRef.current) return;
      const sharedChanged = sharedGenerationRef.current !== sharedGeneration;
      const active = new Set(
        [agentsHref, integrationsHref].filter((href): href is string => href !== null),
      );
      setBadges((current) => {
        const next: Record<string, number> = {};
        for (const [href, count] of Object.entries(current)) {
          if (active.has(href)) next[href] = count;
        }
        if (!sharedChanged && queueOutcome && queueOutcome.count !== null && agentsHref) {
          if (queueOutcome.count > 0) next[agentsHref] = queueOutcome.count;
          else delete next[agentsHref];
        }
        if (integrationsOutcome && integrationsOutcome.count !== null && integrationsHref) {
          if (integrationsOutcome.count > 0) next[integrationsHref] = integrationsOutcome.count;
          else delete next[integrationsHref];
        }
        return next;
      });
      if (!reviewHref) setReviewCount(0);
      else if (!sharedChanged && queueOutcome && queueOutcome.count !== null) {
        setReviewCount(queueOutcome.count);
      }
    })();
  }, [agentsHref, integrationsHref, reviewHref]);

  useEffect(() => {
    load();
    if (!agentsHref && !integrationsHref && !reviewHref) return;
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [agentsHref, integrationsHref, reviewHref, load]);

  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (sharedReviewCount === undefined) return;
    // A queue action just changed the shared projection. Bumping this generation makes any
    // in-flight read skip its now-stale queue count while still applying the integrations count.
    sharedGenerationRef.current += 1;
    setReviewCount(sharedReviewCount);
    setBadges((current) => {
      if (!agentsHref || current[agentsHref] === sharedReviewCount) return current;
      const next = { ...current };
      if (sharedReviewCount > 0) next[agentsHref] = sharedReviewCount;
      else delete next[agentsHref];
      return next;
    });
  }, [sharedReviewCount, agentsHref]);

  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  return { badges, reviewCount };
}
