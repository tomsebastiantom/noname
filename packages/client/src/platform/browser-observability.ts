import {
  type AnalyticsAttributionContext,
  type BrowserSDK,
  init,
  getBrowserSessionId as sdkBrowserSessionId,
} from "@noname/browser-sdk";
import { flagsRoutes, type PublicFlag, publicFlagsPageSchema } from "@noname/contracts";
import { resolveOrgIdFromHostname } from "../auth/org";
import {
  apiHeaders,
  hydrateTokenFromCookie,
  sessionUserEmail,
  sessionUserId,
} from "../auth/session";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";
import { deploymentReplayOptions } from "./browser-replay-policy";

let sdk: BrowserSDK | null = null;
let flagsSnapshot: Record<string, unknown> = {};
const flagListeners = new Set<() => void>();
const layoutRefreshListeners = new Set<() => void>();

let layoutFlagKeys = new Set<string>();
let flagBridgeInstalled = false;
let layoutRefreshTimer: ReturnType<typeof setTimeout> | null = null;

const LAYOUT_REFRESH_DEBOUNCE_MS = 400;

export type ObservabilityContext = AnalyticsAttributionContext;

function emitFlagsChanged(): void {
  for (const listener of flagListeners) {
    listener();
  }
}

function syncFlagsFromSdk(): void {
  if (!sdk) return;
  flagsSnapshot = sdk.flags.getAll();
  emitFlagsChanged();
}

function scheduleLayoutRefresh(key: string): void {
  if (!layoutFlagKeys.has(key)) return;
  if (layoutRefreshTimer) clearTimeout(layoutRefreshTimer);
  layoutRefreshTimer = setTimeout(() => {
    layoutRefreshTimer = null;
    for (const listener of layoutRefreshListeners) {
      listener();
    }
  }, LAYOUT_REFRESH_DEBOUNCE_MS);
}

function installFlagBridge(): void {
  if (!sdk || flagBridgeInstalled) return;
  flagBridgeInstalled = true;
  sdk.flags.onAnyUpdate((key) => {
    syncFlagsFromSdk();
    scheduleLayoutRefresh(key);
  });
}

async function loadLayoutFlagKeys(_orgId: string): Promise<void> {
  try {
    const keys = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: { items: PublicFlag[]; nextCursor: string | null } = await apiFetchDataParsed(
        buildPageUrl(flagsRoutes.public, {
          limit: 200,
          ...(cursor !== null ? { cursor } : {}),
        }),
        publicFlagsPageSchema,
      );
      for (const flag of page.items) {
        if (flag.schemaId || flag.variantId) {
          keys.add(flag.key);
        }
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    layoutFlagKeys = keys;
  } catch {
    // Layout-bound keys are best-effort — fall back to expression-only updates.
  }
}

/** Wire @noname/browser-sdk once per page load (host concern — not json-render catalog). */
let initPromise: Promise<void> | null = null;

export function initBrowserObservability(): Promise<void> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (sdk || typeof window === "undefined") return;

    const orgId = await resolveOrgIdFromHostname(window.location.hostname);
    if (!orgId) return;

    const getHeaders = (): Record<string, string> => {
      const auth = apiHeaders() as Record<string, string>;
      return { "x-org-id": orgId, ...auth };
    };

    try {
      sdk = await init({
        getHeaders,
        // Performance resource entries are diagnostic noise for product analytics, and each observation of the
        // analytics transport itself used to feed another event back into it. Keep web vitals/navigation timing;
        // resource timing stays available to SDK consumers that opt in.
        performance: { captureResourceTiming: false },
        replay: deploymentReplayOptions(),
        trace: { propagateFetch: true, exportSpans: true },
      });
      if (!sdk.enabled) return;
      // Distinguish "the org has no flags" from "flags could not load"; the latter falls back to defaults on
      // purpose, and an operator should be able to see why in the console.
      if (sdk.flags.getStatus() === "failed") {
        console.warn(
          `[observability] flags unavailable: ${sdk.flags.getLastError() ?? "unknown error"}`,
        );
      }
      installFlagBridge();
      void loadLayoutFlagKeys(orgId);
      syncObservabilityUserFromSession();
      // The page loader no longer awaits this init, so the first page has already handed its context over
      // while the SDK was null. Apply it now that attribution and flags can actually be delivered.
      const pending = pendingContext;
      pendingContext = null;
      if (pending) {
        await applyObservabilityContext(sdk, pending.context, pending.edgeFlags, pending.options);
      }
    } catch {
      // Unavailable in SSR, bots, or when privacy blocks init.
    }
  })();

  return initPromise;
}

/** Link JWT account to SDK events/errors after login or on page load. */
export function syncObservabilityUserFromSession(): void {
  if (!sdk) return;
  hydrateTokenFromCookie();
  const userId = sessionUserId();
  if (!userId) {
    sdk.clearUser();
    return;
  }
  const email = sessionUserEmail();
  sdk.setUser(email ? { id: userId, email } : { id: userId });
}

/** Drop account attribution on logout. */
export function clearObservabilityUser(): void {
  sdk?.clearUser();
  sdk?.analytics.setContext({
    schemaId: null,
    variantId: null,
    audienceKey: null,
    audienceDefinitionVersion: null,
    bindingId: null,
    bindingVersion: null,
    decisionId: null,
    pageKey: null,
    locale: null,
  });
  void sdk?.flags.evaluate();
}

interface PendingObservabilityContext {
  context: ObservabilityContext;
  edgeFlags?: Record<string, unknown>;
  options: { preview?: boolean };
}

/**
 * The page context handed over before the SDK finished starting.
 *
 * The page loader deliberately does not await telemetry init (a host lookup and the replay recorder's rrweb
 * import), so the first schema response can arrive while `sdk` is still null. Keep that context here and apply
 * it from `initBrowserObservability` once the SDK is ready — dropping it would lose the first page's experience
 * attribution and edge flags.
 */
let pendingContext: PendingObservabilityContext | null = null;

async function applyObservabilityContext(
  target: BrowserSDK,
  context: ObservabilityContext,
  edgeFlags: Record<string, unknown> | undefined,
  options: { preview?: boolean },
): Promise<void> {
  target.analytics.setContext(context);

  if (edgeFlags) {
    target.flags.seed(edgeFlags);
    flagsSnapshot = { ...flagsSnapshot, ...edgeFlags };
    emitFlagsChanged();
  }

  await target.flags.evaluate({
    schemaId: context.schemaId,
    variantId: context.variantId,
    contextProperties: Object.fromEntries(
      Object.entries({ pageKey: context.pageKey, locale: context.locale }).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  });
  syncFlagsFromSdk();
  if (!options.preview) target.analytics.pageView();
}

/**
 * Apply server-resolved experience dimensions and re-evaluate flags for the current subject.
 *
 * `preview` suppresses the page-view emission: an authorized admin preview is not visitor traffic and must
 * not appear in production analytics (RFC-PREVIEW-001). Flags are still seeded — the preview needs them to
 * render truthfully.
 *
 * When the SDK is not ready yet the call is queued (latest page wins) and applied when `init()` finishes;
 * callers never wait for telemetry before the page renders.
 */
export async function syncBrowserObservabilityContext(
  context: ObservabilityContext,
  edgeFlags?: Record<string, unknown>,
  options: { preview?: boolean } = {},
): Promise<void> {
  pendingContext = null;
  if (!sdk) {
    pendingContext = { context, edgeFlags, options };
    return;
  }
  await applyObservabilityContext(sdk, context, edgeFlags, options);
}

/** Subscribe to live flag snapshots for json-render `$state` paths under `/flags/*`. */
export function subscribeFlags(listener: () => void): () => void {
  flagListeners.add(listener);
  return () => {
    flagListeners.delete(listener);
  };
}

export function getFlagsSnapshot(): Record<string, unknown> {
  return flagsSnapshot;
}

/** Debounced edge schema refresh when layout-bound flags change (schemaId / variantId). */
export function subscribeFlagLayoutRefresh(listener: () => void): () => void {
  layoutRefreshListeners.add(listener);
  return () => {
    layoutRefreshListeners.delete(listener);
  };
}

export function getBrowserSdk(): BrowserSDK | null {
  return sdk;
}

/**
 * Counts only the synchronous invocation of background work. Mount/polling handlers are invoked
 * synchronously inside `runBrowserBackground`, so the catalog wrapper can skip opening an action
 * for them; once a background continuation awaits, the count is back to zero and a real user click
 * in that window still opens its own action root (the SDK background scope remains, but an
 * explicit `runAction` always wins — P1-2 fix round).
 */
let backgroundInvocationDepth = 0;

export function isBrowserBackgroundInvocation(): boolean {
  return backgroundInvocationDepth > 0;
}

/**
 * Run an explicit user action under one browser trace root. The SDK is started lazily, so an action
 * before telemetry init simply runs untraced rather than waiting for the recorder.
 */
export function runBrowserAction<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  if (sdk && typeof sdk.trace.runAction === "function") {
    return sdk.trace.runAction(name, work);
  }
  // Start synchronously so callers that relied on execute() starting in the same tick keep working;
  // the result is still a promise, so callers can await the action.
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * Mark mount, polling and scheduled work as background: its fetches must not be attributed to a
 * user action or the page-load root (the SDK's fetch patch gives them their own fetch-root trace).
 */
export function runBrowserBackground<T>(work: () => T | Promise<T>): Promise<T> {
  const run = (): T | Promise<T> => {
    backgroundInvocationDepth += 1;
    try {
      return work();
    } finally {
      backgroundInvocationDepth -= 1;
    }
  };
  if (sdk && typeof sdk.trace.runBackground === "function") {
    return sdk.trace.runBackground(run);
  }
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(error);
  }
}

export function getBrowserSessionId(): string | null {
  // The SDK is still starting (or never will, when telemetry is unavailable): the id comes from the same
  // cheap session record `init()` adopts, so the first schema request does not have to wait for it.
  if (sdk) return sdk.replay.getSessionId();
  try {
    return sdkBrowserSessionId();
  } catch {
    return null;
  }
}
