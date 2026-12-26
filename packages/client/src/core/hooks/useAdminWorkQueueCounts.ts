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
      type Outcome = { href: string; count: number | null };
      const read = async (href: string, loadCount: () => Promise<number>): Promise<Outcome> => {
        try {
          return { href, count: await loadCount() };
        } catch {
          return { href, count: null };
        }
      };
      const outcomes = await Promise.all([
        agentsHref
          ? read(agentsHref, async () => (await fetchAgentReviewQueue()).reviews.length)
          : Promise.resolve(null),
        integrationsHref
          ? read(integrationsHref, async () => {
              const overview = await apiFetchDataParsed(adminOverviewPath, adminOverviewSchema);
              return overview.attention
                .filter((item) => item.id === "deliveries_failed")
                .reduce((sum, item) => sum + item.count, 0);
            })
          : Promise.resolve(null),
      ]);
      if (request !== requestRef.current) return;
      const active = new Set(
        [agentsHref, integrationsHref].filter((href): href is string => href !== null),
      );
      setBadges((current) => {
        const next: Record<string, number> = { ...current };
        for (const href of Object.keys(next)) {
          if (!active.has(href)) delete next[href];
        }
        for (const outcome of outcomes) {
          if (!outcome || outcome.count === null) continue;
          if (outcome.count > 0) next[outcome.href] = outcome.count;
          else delete next[outcome.href];
        }
        return next;
      });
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
