/** Client-side navigation and the one location store every URL-state reader subscribes to. */

import { useSyncExternalStore } from "react";

export type AppLocation = {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
};

const EMPTY_LOCATION: AppLocation = { pathname: "", search: "", hash: "" };

let cachedLocation: AppLocation = EMPTY_LOCATION;
let cachedHref = "";

/**
 * The current app-relative location as a stable snapshot.
 *
 * `useSyncExternalStore` requires the same object until the URL changes, so the cache is keyed
 * by the complete href (path + query + hash).
 */
export function getAppLocation(): AppLocation {
  if (typeof window === "undefined") return EMPTY_LOCATION;
  const { pathname, search, hash } = window.location;
  const href = `${pathname}${search}${hash}`;
  if (href !== cachedHref) {
    cachedHref = href;
    cachedLocation = { pathname, search, hash };
  }
  return cachedLocation;
}

export function appLocationHref(location: AppLocation): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

export function navigateApp(path: string, options?: { replace?: boolean }): void {
  if (path === appLocationHref(getAppLocation())) return;
  if (options?.replace) {
    history.replaceState(null, "", path);
  } else {
    history.pushState(null, "", path);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function subscribeAppLocation(onStoreChange: () => void): () => void {
  window.addEventListener("popstate", onStoreChange);
  return () => window.removeEventListener("popstate", onStoreChange);
}

/** Subscribe an admin component to the complete app location through one shared store. */
export function useAppLocation(): AppLocation {
  return useSyncExternalStore(subscribeAppLocation, getAppLocation, () => EMPTY_LOCATION);
}

function getPathnameSnapshot(): string {
  return typeof window === "undefined" ? "" : window.location.pathname;
}

/** Pathname-only subscription; query/hash changes do not re-render its consumers. */
export function useAppPathname(): string {
  return useSyncExternalStore(subscribeAppLocation, getPathnameSnapshot, () => "");
}
