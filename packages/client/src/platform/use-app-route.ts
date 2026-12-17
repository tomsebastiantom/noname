import { storeSlugFromHost } from "@noname/shared";
import { useSyncExternalStore } from "react";
import { resolveRoute } from "../platform-routes";
import { getPathname, subscribeAppLocation } from "./app-navigation";

export interface AppRouteState {
  storeSlug: string | null;
  pathname: string;
  platformRoute: boolean;
  /** True for `/admin`+ paths whose route/panel come only from the server manifest. */
  adminManifest: boolean;
  template: string;
  adminRoute: boolean;
  editMode: boolean;
}

/** Route resolution for App: pathname subscription + platform/storefront branch + guards inputs. */
export function useAppRoute(): AppRouteState {
  const pathname = useSyncExternalStore(subscribeAppLocation, getPathname, getPathname);
  const route = resolveRoute(pathname);
  const adminManifest = route.kind === "admin";
  const platformRoute = route.kind === "platform";
  const template = route.kind === "platform" ? route.template : "storefront";
  const adminRoute = route.kind === "storefront" ? false : route.requiresAuth;
  const editMode = new URLSearchParams(window.location.search).get("edit") === "true";
  const storeSlug = storeSlugFromHost(window.location.hostname);
  return { storeSlug, pathname, platformRoute, adminManifest, template, adminRoute, editMode };
}
