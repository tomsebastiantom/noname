import type {
  PreviewEnvironment,
  PreviewPageDraft,
  ReviewShareState,
  ReviewShareStatus,
} from "@noname/contracts/edge";
import { appLocationHref } from "../../platform/app-navigation";
import { appLocationFromHref, withAppQuery } from "../../platform/app-url-state";
import type { EditorShellLabels } from "../schemas/components";

/**
 * The preview toolbar's pure half: what the selectors mean, what a preview link should open, and how a
 * share's state reads. No fetch, no React — so the decisions are testable without a DOM.
 *
 * The axes here are the signed view context (REVIEW-LINK-OPTIONS §11.1): environment, changeset, audience
 * and locale. The ticket's "revision" selector is `environment` (live vs the preview environment) plus the
 * **changeset** it resolves: the content model keeps one preview row per `(type, key, segment)`, so an
 * older snapshot's *layout* is not renderable — but a share must still say which changeset it approves.
 */

export type PreviewAxes = {
  environment: PreviewEnvironment;
  /** The changeset (snapshot) a share and an approval bind to. Null = none chosen, and no share allowed. */
  snapshotId: string | null;
  audienceKey: string | null;
  locale: string | null;
  /** A signed unpublished page draft; preserved across axis changes in the editor toolbar. */
  pageDraft?: PreviewPageDraft | null;
};

export type PreviewSessionState = {
  active: boolean;
  environment?: PreviewEnvironment;
  snapshotId?: string | null;
  audienceKey?: string | null;
  locale?: string | null;
  shareId?: string | null;
  pageDraft?: PreviewPageDraft | null;
};

/**
 * No session means **live**, not "preview by default": the toolbar must show what the page actually
 * resolves as, or the first thing it teaches the user is that the selector is decorative.
 */
export const DEFAULT_PREVIEW_AXES: PreviewAxes = {
  environment: "live",
  snapshotId: null,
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
  return appLocationHref(
    withAppQuery(appLocationFromHref(href), {
      edit: null,
      previewAudience: null,
      locale: null,
    }),
  );
}

/**
 * The editor's own URL with the preview overrides removed, `edit=true` kept.
 *
 * This is what the toolbar navigates to after minting or exiting: the `?previewAudience=` parameter still
 * outranks the session per axis (it is the current request's explicit intent), so leaving it in the URL
 * after "exit" would keep the audience active — which is exactly what "exit" must not do.
 */
export function editorUrlWithoutPreviewParams(href: string): string {
  return appLocationHref(
    withAppQuery(appLocationFromHref(href), {
      previewAudience: null,
      locale: null,
    }),
  );
}

/** The session is the truth; an inactive session means "no axes", not "the defaults I last picked". */
export function axesFromSession(state: PreviewSessionState | null): PreviewAxes {
  if (!state?.active) return { ...DEFAULT_PREVIEW_AXES };
  return {
    environment: state.environment ?? "preview",
    snapshotId: state.snapshotId ?? null,
    audienceKey: state.audienceKey ?? null,
    locale: state.locale ?? null,
    ...(state.pageDraft ? { pageDraft: state.pageDraft } : {}),
  };
}

/** The whole context in one request, so a change to one axis cannot leave the others half-applied. */
export function sessionInput(axes: PreviewAxes): PreviewAxes {
  return {
    environment: axes.environment,
    snapshotId: axes.snapshotId || null,
    audienceKey: axes.audienceKey || null,
    locale: axes.locale || null,
    ...(axes.pageDraft ? { pageDraft: axes.pageDraft } : {}),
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

export function audienceOptions(
  keys: readonly string[],
  labels: EditorShellLabels,
): SelectOption[] {
  return [
    { value: "", label: labels.previewAllVisitorsLabel },
    ...[...keys].sort().map((key) => ({ value: key, label: key })),
  ];
}

export function localeOptions(
  locales: readonly string[],
  defaultLocale: string,
  labels: EditorShellLabels,
): SelectOption[] {
  const unique = [...new Set([defaultLocale, ...locales].filter(Boolean))];
  const others = unique.filter((locale) => locale !== defaultLocale);
  return [
    {
      value: "",
      label: labels.previewLocaleDefaultTemplate.replace("{locale}", defaultLocale || "en"),
    },
    ...others.map((locale) => ({ value: locale, label: locale })),
  ];
}

/**
 * The revision selector. "Preview" renders the **published changeset**, not the unsaved draft: a draft
 * edit made after the last publish-to-preview is invisible until it is published again. The hint says so —
 * the old label ("pending changes") promised something the read path does not do.
 */
export function revisionOptions(labels: EditorShellLabels): SelectOption[] {
  return [
    { value: "preview", label: labels.previewRevisionPreviewLabel },
    { value: "live", label: labels.previewRevisionLiveLabel },
  ];
}

/** The open changesets a share can bind to, newest first. A promoted or discarded one cannot be shared. */
export function changesetOptions(
  snapshots: readonly {
    id: string;
    label: string;
    state: "open" | "promoted" | "discarded";
    createdAt: string;
  }[],
  labels: EditorShellLabels,
): SelectOption[] {
  const open = snapshots
    .filter((snapshot) => snapshot.state === "open")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return [
    {
      value: "",
      label:
        open.length > 0 ? labels.previewNoChangesetChosenLabel : labels.previewNoOpenChangesetLabel,
    },
    ...open.map((snapshot) => ({ value: snapshot.id, label: snapshot.label })),
  ];
}

/** The newest changeset that is still open, or null when nothing has been published to preview yet. */
export function latestOpenSnapshot<
  T extends { state: "open" | "promoted" | "discarded"; createdAt: string },
>(snapshots: readonly T[]): T | null {
  const open = snapshots.filter((snapshot) => snapshot.state === "open");
  return [...open].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
}

const SHARE_STATE_LABEL_KEYS: Record<ReviewShareState, keyof EditorShellLabels> = {
  pending: "previewSharePendingLabel",
  approved: "previewShareApprovedLabel",
  changes_requested: "previewShareChangesRequestedLabel",
  revoked: "previewShareRevokedLabel",
  expired: "previewShareExpiredLabel",
};

export function shareStateLabel(state: ReviewShareState, labels: EditorShellLabels): string {
  return labels[SHARE_STATE_LABEL_KEYS[state]];
}

export function shareStatusSummary(
  status: ReviewShareStatus | null,
  labels: EditorShellLabels,
): string {
  if (!status) return labels.previewShareNoLinkLabel;
  const state = shareStateLabel(status.state, labels);
  if (status.stale) return labels.previewShareStaleTemplate.replace("{state}", state);
  return state;
}
