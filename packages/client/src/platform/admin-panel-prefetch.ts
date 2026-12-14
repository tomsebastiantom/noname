import type { Spec } from "@json-render/core";
import { edgeSchemaPath, edgeSchemaResponseSchema } from "@noname/contracts";
import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";
import { apiHeaders } from "../auth/session";
import { platformTemplateFromPath } from "../platform-routes";
import { assertAdminPanelSpec } from "./admin-layout";

const panelCache = new Map<string, Spec>();
const inflight = new Map<string, Promise<Spec | null>>();
let generation = 0;

export function getCachedAdminPanel(template: string): Spec | undefined {
  return panelCache.get(template);
}

export function setCachedAdminPanel(template: string, spec: Spec): void {
  panelCache.set(template, spec);
}

export function clearAdminPanelCache(): void {
  generation += 1;
  panelCache.clear();
  inflight.clear();
}

function panelTemplateFromHref(href: string): string | null {
  const path = href.split("?")[0]?.split("#")[0]?.trim();
  if (!path?.startsWith("/admin") && !path?.startsWith("/account")) {
    return null;
  }
  return platformTemplateFromPath(path);
}

async function fetchAdminPanelSpec(storeSlug: string, template: string): Promise<Spec | null> {
  const headers = apiHeaders();
  const res = await fetchWithTimeout(
    edgeSchemaPath(storeSlug, `template=${encodeURIComponent(template)}`),
    { headers },
    HTTP_BUDGETS.prefetch,
  );
  if (!res.ok) return null;

  // Parse at the boundary: a renamed or dropped server field fails here instead of becoming undefined below.
  const parsed = edgeSchemaResponseSchema.safeParse(
    ((await res.json()) as { data?: unknown }).data,
  );
  if (!parsed.success) return null;

  const tree = parsed.data.layout;
  if (!tree || parsed.data.renderAs !== "panel") return null;

  try {
    return assertAdminPanelSpec(tree);
  } catch {
    return null;
  }
}

/** Prefetch admin panel spec on sidebar hover (U4). No-op when cached or in flight. */
export function prefetchAdminPanel(storeSlug: string, href: string): void {
  const template = panelTemplateFromHref(href);
  if (!template || panelCache.has(template) || inflight.has(template)) {
    return;
  }

  const requestedGeneration = generation;
  const promise = fetchAdminPanelSpec(storeSlug, template)
    .then((spec) => {
      // A 401/403 clears the cache while this hover is in flight; its spec belongs to the old authority.
      if (spec && requestedGeneration === generation) panelCache.set(template, spec);
      return spec;
    })
    .finally(() => {
      inflight.delete(template);
    });

  inflight.set(template, promise);
}
