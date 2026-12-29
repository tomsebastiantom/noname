import { storeSlugFromHost } from "@noname/shared";
import { resolveRoute } from "../platform-routes";
import { useAppPathname } from "./app-navigation";
import { useAppQueryParam } from "./app-url-state";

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
  const pathname = useAppPathname();
  const [edit] = useAppQueryParam("edit");
  const route = resolveRoute(pathname);
  const adminManifest = route.kind === "admin";
  const platformRoute = route.kind === "platform";
  const template = route.kind === "platform" ? route.template : "storefront";
  const adminRoute = route.kind === "storefront" ? false : route.requiresAuth;
  const editMode = edit === "true";
  const storeSlug = storeSlugFromHost(window.location.hostname);
  return { storeSlug, pathname, platformRoute, adminManifest, template, adminRoute, editMode };
}
