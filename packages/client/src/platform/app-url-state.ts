import { useCallback, useEffect, useRef, useState } from "react";
import { type AppLocation, appLocationHref, getAppLocation, navigateApp } from "./app-navigation";

/** A full app-relative URL as an object. */
export function appLocationFromHref(href: string): AppLocation {
  const url = new URL(href, "http://app.invalid");
  return { pathname: url.pathname, search: url.search, hash: url.hash };
}

/** Build an app-relative URL from a path and explicit query values, using the shared query writer. */
export function appHref(
  path: string,
  query: Readonly<Record<string, string | null | undefined>> = {},
): string {
  return appLocationHref(withAppQuery(appLocationFromHref(path), query));
}

/** Read one query parameter through the shared URL parsing path. */
export function appQueryValue(location: AppLocation, key: string): string | null {
  return new URLSearchParams(location.search).get(key);
}

/**
 * Replace the named query parameters while preserving every other parameter and the hash.
 *
 * `null`, `undefined` and the empty string remove the parameter, so cleared fields never leave
 * `?field=` noise in a shared URL. The caller owns whether a non-empty value is valid.
 */
export function withAppQuery(
  location: AppLocation,
  changes: Readonly<Record<string, string | null | undefined>>,
): AppLocation {
  const params = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === "") params.delete(key);
    else params.set(key, value);
  }
  const search = params.toString();
  return {
    pathname: location.pathname,
    search: search ? `?${search}` : "",
    hash: location.hash,
  };
}

export interface AppUrlStateOptions<T> {
  parse: (location: AppLocation) => T;
  serialize: (value: T, location: AppLocation) => string;
  /**
   * Checked whenever the URL changes, including writes made through this hook's own setter
   * (`navigateApp` notifies all subscribers through `popstate`). Return false to restore the
   * current URL and keep the current value. Used by editors with unsaved changes; ordinary
   * filters and deep links leave it unset.
   */
  beforeLeave?: (current: T, next: T) => boolean;
}

export interface AppUrlNavigateOptions {
  replace?: boolean;
}

export type AppUrlStateSetter<T> = (
  next: T | ((current: T) => T),
  options?: AppUrlNavigateOptions,
) => void;

/**
 * Typed URL state for one screen.
 *
 * The URL is the source of truth. The hook owns the shared browser mechanics — initial parse,
 * `popstate` subscription, push/replace through `navigateApp`, server-render safety and an optional
 * leave guard — while the domain owns only `parse` and `serialize`. Browser and in-app navigation
 * therefore update the same value instead of each component keeping a private URL mirror.
 */
export function useAppUrlState<T>(options: AppUrlStateOptions<T>): [T, AppUrlStateSetter<T>] {
  const parseRef = useRef(options.parse);
  parseRef.current = options.parse;
  const serializeRef = useRef(options.serialize);
  serializeRef.current = options.serialize;
  const beforeLeaveRef = useRef(options.beforeLeave);
  beforeLeaveRef.current = options.beforeLeave;

  const [value, setValue] = useState<T>(() => parseRef.current(getAppLocation()));
  const valueRef = useRef(value);
  valueRef.current = value;
  const currentHrefRef = useRef(appLocationHref(getAppLocation()));

  useEffect(() => {
    const onPopState = () => {
      const location = getAppLocation();
      const href = appLocationHref(location);
      if (href === currentHrefRef.current) return;

      const next = parseRef.current(location);
      const current = valueRef.current;
      if (beforeLeaveRef.current && !beforeLeaveRef.current(current, next)) {
        // The browser has already moved history; put the current URL back without notifying again.
        window.history.pushState(null, "", currentHrefRef.current);
        return;
      }
      currentHrefRef.current = href;
      valueRef.current = next;
      setValue(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback<AppUrlStateSetter<T>>((next, navigateOptions) => {
    const current = valueRef.current;
    const resolved = typeof next === "function" ? (next as (current: T) => T)(current) : next;
    const location = getAppLocation();
    const targetHref = serializeRef.current(resolved, location);
    if (targetHref === appLocationHref(location)) return;
    navigateApp(targetHref, { replace: navigateOptions?.replace });
  }, []);

  return [value, navigate];
}

export interface AppQueryParamOptions {
  /** Normalize an untrusted query value into the typed string or null. Defaults to trimmed non-empty. */
  normalize?: (raw: string | null) => string | null;
}

function defaultNormalize(raw: string | null): string | null {
  const value = raw?.trim() ?? "";
  return value ? value : null;
}

/**
 * One nullable string query parameter as typed URL state. Empty, missing and rejected values read
 * as null; writing null removes the parameter. Other query parameters and the hash are preserved.
 */
export function useAppQueryParam(
  key: string,
  options?: AppQueryParamOptions,
): [string | null, AppUrlStateSetter<string | null>] {
  const normalizeRef = useRef(options?.normalize ?? defaultNormalize);
  normalizeRef.current = options?.normalize ?? defaultNormalize;
  return useAppUrlState<string | null>({
    parse: (location) => normalizeRef.current(appQueryValue(location, key)),
    serialize: (value, location) =>
      appLocationHref(
        withAppQuery(location, {
          [key]: value === null ? null : normalizeRef.current(value),
        }),
      ),
  });
}
