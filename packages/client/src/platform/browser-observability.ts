import { type AnalyticsAttributionContext, type BrowserSDK, init } from "@noname/browser-sdk";
import { type PublicFlag, flagsRoutes, publicFlagsPageSchema } from "@noname/contracts";
import { resolveOrgIdFromHostname } from "../auth/org";
import {
  apiHeaders,
  hydrateTokenFromCookie,
  sessionUserEmail,
  sessionUserId,
} from "../auth/session";
import { apiFetchDataParsed } from "../lib/api";
import { isLocalDevHost } from "../lib/dev-host";
import { buildPageUrl } from "../lib/pagination";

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
        replay: { sampleRate: isLocalDevHost() ? 1 : 0 },
        trace: { propagateFetch: true },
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

/**
 * Apply server-resolved experience dimensions and re-evaluate flags for the current subject.
 *
 * `preview` suppresses the page-view emission: an authorized admin preview is not visitor traffic and must
 * not appear in production analytics (RFC-PREVIEW-001). Flags are still seeded — the preview needs them to
 * render truthfully.
 */
export async function syncBrowserObservabilityContext(
  context: ObservabilityContext,
  edgeFlags?: Record<string, unknown>,
  options: { preview?: boolean } = {},
): Promise<void> {
  if (!sdk) return;

  sdk.analytics.setContext(context);

  if (edgeFlags) {
    sdk.flags.seed(edgeFlags);
    flagsSnapshot = { ...flagsSnapshot, ...edgeFlags };
    emitFlagsChanged();
  }

  await sdk.flags.evaluate({
    schemaId: context.schemaId,
    variantId: context.variantId,
    contextProperties: Object.fromEntries(
      Object.entries({ pageKey: context.pageKey, locale: context.locale }).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  });
  syncFlagsFromSdk();
  if (!options.preview) sdk.analytics.pageView();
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

export function getBrowserSessionId(): string | null {
  return sdk?.replay.getSessionId() ?? null;
}
