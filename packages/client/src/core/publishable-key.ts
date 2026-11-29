import { storeSlugFromHost } from "@noname/shared";
import type { TenantBootstrap } from "../catalog-loader";

/**
 * The store's publishable key, as delivered by the boot document.
 *
 * It is public by design (docs/2026-09-07/PUBLIC-ACCESS-MODEL.md) and it rotates. Holding it in
 * `sessionStorage` made a rotation invisible to open tabs, so it is kept in memory and re-read from
 * `/bootstrap` when a request says it is stale (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
 */

let currentKey: string | null = null;
/** One in-flight refetch shared by every caller that noticed the same stale key. */
let inFlight: Promise<string | null> | null = null;

/**
 * The tenant slug for this page. Delegated to the shared parser so a preview host
 * (`preview.<slug>.<tld>`) resolves the tenant, not the literal label "preview", and reserved
 * labels do not resolve at all.
 */
export function bootstrapSlugFromHost(hostname: string): string {
  return storeSlugFromHost(hostname) ?? "";
}

function slugFromLocation(): string {
  if (typeof window === "undefined") return "";
  return bootstrapSlugFromHost(window.location.hostname);
}

async function fetchKey(): Promise<string | null> {
  const slug = slugFromLocation();
  if (!slug) return null;
  try {
    const res = await fetch(`/api/tenants/${encodeURIComponent(slug)}/bootstrap`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: TenantBootstrap };
    return body.data?.publishableKey ?? null;
  } catch {
    return null;
  }
}

/** Called by the page loader with the bootstrap it already fetched — no extra request. */
export function setPublishableKey(key: string | null): void {
  currentKey = key;
}

export function clearPublishableKey(): void {
  currentKey = null;
  inFlight = null;
}

/**
 * Returns the known key. With `force`, re-reads the boot document (single-flight) so a rotation is
 * picked up after a 401 instead of waiting for a new page load.
 */
export async function getPublishableKey(force = false): Promise<string | null> {
  if (!force) {
    if (currentKey) return currentKey;
    inFlight ??= fetchKey().finally(() => {
      inFlight = null;
    });
    const key = await inFlight;
    currentKey = key;
    return key;
  }

  inFlight ??= fetchKey().finally(() => {
    inFlight = null;
  });
  const key = await inFlight;
  currentKey = key;
  return key;
}
