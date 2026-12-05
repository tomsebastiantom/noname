import type {
  PreviewEnvironment,
  ReviewShareState,
  ReviewShareStatus,
} from "@noname/contracts/edge";

/**
 * The preview toolbar's pure half: what the three selectors mean, what a preview link should open, and
 * how a share's state reads. No fetch, no React — so the decisions are testable without a DOM.
 *
 * The axes here are the signed view context (REVIEW-LINK-OPTIONS §11.1). The ticket's "revision" selector
 * is `environment`: the content model keeps **one** preview row per `(type, key, segment)` — publishing to
 * preview replaces the previous preview sibling — so "an older snapshot" is not renderable and offering it
 * would be a selector that lies. Live vs preview is the revision a reviewer actually chooses between.
 */

export type PreviewAxes = {
  environment: PreviewEnvironment;
  audienceKey: string | null;
  locale: string | null;
};

export type PreviewSessionState = {
  active: boolean;
  environment?: PreviewEnvironment;
  audienceKey?: string | null;
  locale?: string | null;
};

/**
 * No session means **live**, not "preview by default": the toolbar must show what the page actually
 * resolves as, or the first thing it teaches the user is that the selector is decorative.
 */
export const DEFAULT_PREVIEW_AXES: PreviewAxes = {
  environment: "live",
  audienceKey: null,
  locale: null,
};

/**
 * The storefront path a preview should open, derived from the editor's current location.
 *
 * The editor *is* the storefront URL plus `edit=true`; opening that URL unchanged would open the editor in
 * a second tab. The QA override parameters go too: once they live in the signed session, leaving them in the
 * URL would make the preview tab disagree with the session it just minted.
 */
export function previewTargetPath(href: string): string {
  const url = new URL(href, "http://preview.invalid");
  for (const parameter of ["edit", "previewAudience", "locale"]) {
    url.searchParams.delete(parameter);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The session is the truth; an inactive session means "no axes", not "the defaults I last picked". */
export function axesFromSession(state: PreviewSessionState | null): PreviewAxes {
  if (!state?.active) return { ...DEFAULT_PREVIEW_AXES };
  return {
    environment: state.environment ?? "preview",
    audienceKey: state.audienceKey ?? null,
    locale: state.locale ?? null,
  };
}

/** The whole context in one request, so a change to one axis cannot leave the others half-applied. */
export function sessionInput(axes: PreviewAxes): PreviewAxes {
  return {
    environment: axes.environment,
    audienceKey: axes.audienceKey || null,
    locale: axes.locale || null,
  };
}

/** Same-origin absolute link from a server-relative path. The origin is the browser's, never the server's. */
export function shareAbsoluteUrl(origin: string, path: string): string {
  return new URL(path, origin).toString();
}

/** The opaque token back out of a review-link path, for the status read. */
export function shareTokenFromPath(path: string): string | null {
  const last = path.split("?")[0]?.split("/").filter(Boolean).pop() ?? null;
  return last ? decodeURIComponent(last) : null;
}

export type SelectOption = { value: string; label: string };

export function audienceOptions(keys: readonly string[]): SelectOption[] {
  return [
    { value: "", label: "All visitors" },
    ...[...keys].sort().map((key) => ({ value: key, label: key })),
  ];
}

export function localeOptions(locales: readonly string[], defaultLocale: string): SelectOption[] {
  const unique = [...new Set([defaultLocale, ...locales].filter(Boolean))];
  return [
    { value: "", label: `Default (${defaultLocale || "en"})` },
    ...unique.map((locale) => ({ value: locale, label: locale })),
  ];
}

export function revisionOptions(): SelectOption[] {
  return [
    { value: "preview", label: "Preview — pending changes" },
    { value: "live", label: "Live — what visitors see" },
  ];
}

/** The newest changeset that is still open, or null when nothing has been published to preview yet. */
export function latestOpenSnapshot<
  T extends { state: "open" | "promoted" | "discarded"; createdAt: string },
>(snapshots: readonly T[]): T | null {
  const open = snapshots.filter((snapshot) => snapshot.state === "open");
  return [...open].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
}

const SHARE_STATE_LABEL: Record<ReviewShareState, string> = {
  pending: "Waiting for review",
  approved: "Approved",
  changes_requested: "Changes requested",
  revoked: "Link revoked",
  expired: "Link expired",
};

export function shareStateLabel(state: ReviewShareState): string {
  return SHARE_STATE_LABEL[state];
}

export function shareStatusSummary(status: ReviewShareStatus | null): string {
  if (!status) return "No review link yet";
  if (status.stale)
    return `${SHARE_STATE_LABEL[status.state]} — stale, the changeset was republished`;
  return SHARE_STATE_LABEL[status.state];
}
