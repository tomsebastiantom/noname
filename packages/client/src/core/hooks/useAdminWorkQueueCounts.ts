import { adminOverviewPath, adminOverviewSchema } from "@noname/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchAgentReviewQueue } from "../../auth/agents";
import { apiFetchDataParsed } from "../../lib/api";

const AGENTS_PATH = "/admin/settings/agents";
const INTEGRATIONS_PATH = "/admin/settings/integrations";

type NavSections = ReadonlyArray<{
  items: ReadonlyArray<{ href: string }>;
}>;

export interface AdminWorkQueueCounts {
  /** Positive counts keyed by their sidebar href; absent when there is no actionable work. */
  badges: Record<string, number>;
}

/**
 * Actionable sidebar counts for the two work queues the owner selected: the agent review queue and
 * failed deliveries. A count is only returned when the matching route is in this caller's manifest
 * (permission-projected) and the read itself succeeded; background failures never invent a zero or
 * a badge. The values come from real queue endpoints, not from unread notifications.
 */
export function adminWorkQueueHrefs(sections: NavSections): {
  agentsHref: string | null;
  integrationsHref: string | null;
} {
  let agentsHref: string | null = null;
  let integrationsHref: string | null = null;
  for (const section of sections) {
    for (const item of section.items) {
      if (item.href === AGENTS_PATH) agentsHref = item.href;
      if (item.href === INTEGRATIONS_PATH) integrationsHref = item.href;
    }
  }
  return { agentsHref, integrationsHref };
}

export function useAdminWorkQueueCounts(
  sections: NavSections,
  refreshKey: string,
): AdminWorkQueueCounts {
  const { agentsHref, integrationsHref } = adminWorkQueueHrefs(sections);
  const [badges, setBadges] = useState<Record<string, number>>({});
  const requestRef = useRef(0);
  const lastRefreshKeyRef = useRef(refreshKey);

  const load = useCallback(() => {
    if (!agentsHref && !integrationsHref) {
      setBadges({});
      return;
    }
    const request = ++requestRef.current;
    void (async () => {
      const next: Record<string, number> = {};
      const reads: Array<Promise<void>> = [];
      if (agentsHref) {
        reads.push(
          fetchAgentReviewQueue()
            .then((queue) => {
              if (queue.reviews.length > 0) next[agentsHref] = queue.reviews.length;
            })
            .catch(() => undefined),
        );
      }
      if (integrationsHref) {
        reads.push(
          apiFetchDataParsed(adminOverviewPath, adminOverviewSchema)
            .then((overview) => {
              const failed = overview.attention
                .filter((item) => item.id === "deliveries_failed")
                .reduce((sum, item) => sum + item.count, 0);
              if (failed > 0) next[integrationsHref] = failed;
            })
            .catch(() => undefined),
        );
      }
      await Promise.all(reads);
      if (request === requestRef.current) setBadges(next);
    })();
  }, [agentsHref, integrationsHref]);

  useEffect(() => {
    load();
    if (!agentsHref && !integrationsHref) return;
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [agentsHref, integrationsHref, load]);

  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    load();
  }, [load, refreshKey]);

  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  return { badges };
}
