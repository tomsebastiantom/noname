import { adminOverviewPath, adminOverviewSchema } from "@noname/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchAgentReviewQueueCounts } from "../../auth/agents";
import { apiFetchDataParsed } from "../../lib/api";

const INTEGRATIONS_PATH = "/admin/settings/integrations";

type NavLinks = ReadonlyArray<{ href: string }>;

export interface AdminWorkQueueCounts {
  /** Positive sidebar badge counts; the draft-review count is global chrome, not a sidebar badge. */
  badges: Record<string, number>;
  /**
   * Actionable draft-review requests for the top-bar "Drafts to review" entry: requests this viewer can
   * advance now (needs my review or ready to apply), never waiting-on-others or resolved rows.
   */
  reviewCount: number;
}

/**
 * Actionable counts for the two work queues: draft reviews (shown once in the top bar) and failed
 * deliveries (shown on the Integrations sidebar item). The review queue no longer badges the Agents
 * sidebar item: that item is setup, not the review destination. Counts come from the real queue
 * endpoints and background failures never invent a zero or a badge.
 *
 * `reviewHref` is the projected manifest route (null when the caller has no destination). The top bar
 * consumes the queue count even when the route is not also a sidebar link.
 */
export function adminWorkQueueHrefs(links: NavLinks): { integrationsHref: string | null } {
  let integrationsHref: string | null = null;
  for (const link of links) {
    if (link.href === INTEGRATIONS_PATH) integrationsHref = link.href;
  }
  return { integrationsHref };
}

export function useAdminWorkQueueCounts(
  links: NavLinks,
  refreshKey: string,
  reviewHref: string | null = null,
  /**
   * The shared `agentReview.counts.actionable` value while the review queue is loaded. Queue
   * actions update that state, so observing it keeps the top-bar entry in step without waiting
   * for a focus or route change.
   */
  sharedReviewCount?: number,
): AdminWorkQueueCounts {
  const { integrationsHref } = adminWorkQueueHrefs(links);
  const [badges, setBadges] = useState<Record<string, number>>({});
  const [reviewCount, setReviewCount] = useState(0);
  const requestRef = useRef(0);
  const sharedGenerationRef = useRef(0);
  const lastRefreshKeyRef = useRef(refreshKey);

  const load = useCallback(() => {
    if (!integrationsHref && !reviewHref) {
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
      const queueRead = reviewHref
        ? read(async () => (await fetchAgentReviewQueueCounts()).actionable)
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
      setBadges((current) => {
        const next: Record<string, number> = {};
        if (integrationsHref) {
          if (integrationsOutcome && integrationsOutcome.count !== null) {
            if (integrationsOutcome.count > 0) next[integrationsHref] = integrationsOutcome.count;
          } else if (current[integrationsHref] !== undefined) {
            next[integrationsHref] = current[integrationsHref] as number;
          }
        }
        return next;
      });
      if (!reviewHref) setReviewCount(0);
      else if (!sharedChanged && queueOutcome && queueOutcome.count !== null) {
        setReviewCount(queueOutcome.count);
      }
    })();
  }, [integrationsHref, reviewHref]);

  useEffect(() => {
    load();
    if (!integrationsHref && !reviewHref) return;
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [integrationsHref, reviewHref, load]);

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
  }, [sharedReviewCount]);

  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  return { badges, reviewCount };
}
