import type { PreviewEnvironment, PreviewPageDraft } from "@noname/contracts/edge";
import { noteSwallowed } from "../../platform/swallowed";
import { isAudienceKey } from "../audiences/audience-key";
import type { PreviewSessionClaims } from "./token";

/**
 * The preview **view context** — the one place a page request's preview axes are decided.
 *
 * What was wrong before: `?previewAudience=` was read from the URL on every schema request and `?locale=`
 * likewise, while the snapshot id existed only in the mint body. Three consequences, all the same defect:
 *
 * - an internal link (no query string) silently dropped the audience and locale, so a reviewer clicking
 *   through the preview stopped previewing;
 * - `use-app-page-loader` never forwards `previewAudience` in edit mode, so the editor canvas could not
 *   preview a variant at all;
 * - nothing tied the axes together, so "live, in French, as VIP" could not be expressed.
 *
 * The fix is not another parameter: the cookie is the context (REVIEW-LINK-OPTIONS §11.1). This module is
 * the pure translation between the signed session and the `GetSchemaOptions` the edge service consumes, so
 * the precedence rule is testable without a route or a database.
 */

export type PreviewViewContext = {
  environment: PreviewEnvironment;
  snapshotId: string | null;
  audienceKey: string | null;
  locale: string | null;
  pageDraft: PreviewPageDraft | null;
};

const EMPTY_CONTEXT: PreviewViewContext = {
  environment: "live",
  snapshotId: null,
  audienceKey: null,
  locale: null,
  pageDraft: null,
};

/** Canonical BCP-47 form, or null when the tag is not one. `Intl` is the repo's existing authority. */
export function canonicalLocale(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch (cause) {
    noteSwallowed("preview.view-context#locale", cause);
    return null;
  }
}

/** An audience key is the shape the audiences domain and the wire schema both accept. */
export function canonicalAudienceKey(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return isAudienceKey(value) ? value : null;
}

/** A snapshot id is a uuid; anything else cannot name a changeset and must not reach the resolver. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function canonicalSnapshotId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && UUID_RE.test(value.trim()) ? value.trim() : null;
}

/** The session's own view context, with a session issued by another org treated as no session. */
export function viewContextFromSession(
  session: PreviewSessionClaims | null,
  orgId: string | null,
): PreviewViewContext {
  if (!session || !orgId || session.orgId !== orgId) return { ...EMPTY_CONTEXT };
  return {
    environment: session.environment,
    snapshotId: session.snapshotId,
    audienceKey: session.audienceKey,
    locale: session.locale,
    pageDraft: session.pageDraft,
  };
}

export type PreviewRequestInput = {
  /** The verified session, or null for a visitor. */
  session: PreviewSessionClaims | null;
  orgId: string | null;
  /** `?previewAudience=` — still supported for the audiences panel's "Preview storefront" link. */
  requestedAudienceKey: string | null;
  /** `?locale=` — an explicit request wins over the session's locale when the caller may preview. */
  requestedLocale: string | null;
  /** Whether this caller may preview an audience right now (server-side permission, never a client flag). */
  canPreviewAudience: boolean;
};

export type PreviewRequestView = PreviewViewContext & {
  /**
   * Why an axis was refused. `audience_forbidden` is only ever produced for an explicit query request;
   * a session's audience is dropped silently when the caller lost the permission, because failing the
   * whole page for a stale cookie of their own would hide content they can legitimately see.
   */
  audienceRefused: boolean;
  /**
   * An explicit `?locale=` that is not a language tag. The route answers 400, exactly as the mint does:
   * a silently ignored request is how "I asked for French and got English" becomes a bug report.
   */
  localeInvalid: boolean;
};

/**
 * Resolve every preview axis for one request.
 *
 * Precedence, per axis:
 *   - audience: explicit `?previewAudience=` > session > none. An explicit request needs `tenant:manage`
 *     (the route answers 403 otherwise). A **session** audience is honoured when the caller holds
 *     `tenant:manage` *or* the cookie is share-derived: the review link was authorized once, at creation,
 *     by an editor with that capability — re-checking it against an anonymous reviewer's empty permission
 *     set would drop the audience and render a page the reviewer was not shown. That was the defect: the
 *     review page said "Audience: vip" while the render was the default.
 *   - locale: explicit `?locale=` > session > none for a signed preview session or an allowed preview caller;
 *     a request from an ordinary visitor cannot override the URL's locale. A malformed authorized value is
 *     `localeInvalid` (400).
 *   - environment/snapshot: the session only. `live` means "resolve live rows"; the snapshot is meaningful
 *     only in `preview`, and is dropped in `live` so a snapshot id cannot leak across environments.
 */
export function resolvePreviewRequest(input: PreviewRequestInput): PreviewRequestView {
  const context = viewContextFromSession(input.session, input.orgId);
  const sessionView =
    input.session && input.orgId && input.session.orgId === input.orgId ? input.session : null;
  // The reviewer's credential: the cookie names the share it was derived from, and that row's audience was
  // authorized when the share was created.
  const sessionAudienceTrusted = Boolean(sessionView?.shareId);
  const mayUseSessionAudience = input.canPreviewAudience || sessionAudienceTrusted;

  const requestedAudience = canonicalAudienceKey(input.requestedAudienceKey?.trim() || null);

  let audienceKey = context.audienceKey;
  if (input.requestedAudienceKey?.trim() && !requestedAudience) {
    // The route rejects a malformed key with 400 before this runs; refusing here as well means no future
    // caller can reach the resolver with a key the audiences domain would not recognize.
    return {
      ...context,
      audienceKey: null,
      locale: canonicalLocale(context.locale),
      audienceRefused: true,
      localeInvalid: false,
    };
  }
  if (requestedAudience) {
    if (!input.canPreviewAudience) {
      return {
        ...context,
        audienceKey: null,
        locale: canonicalLocale(context.locale),
        audienceRefused: true,
        localeInvalid: false,
      };
    }
    audienceKey = requestedAudience;
  } else if (audienceKey && !mayUseSessionAudience) {
    audienceKey = null;
  }

  // The public URL is the locale authority. An explicit `?locale=` is a preview tool and is only
  // honored for a signed preview session or a caller allowed to preview; an anonymous visitor
  // cannot mint a second spelling of a page by adding a query parameter.
  const mayOverrideLocale = input.canPreviewAudience || Boolean(sessionView);
  const requestedLocale = mayOverrideLocale ? input.requestedLocale?.trim() || null : null;
  const requestedCanonical = requestedLocale ? canonicalLocale(requestedLocale) : null;
  const localeInvalid = requestedLocale !== null && requestedCanonical === null;
  const locale = localeInvalid ? null : (requestedCanonical ?? canonicalLocale(context.locale));

  return {
    environment: context.environment,
    snapshotId: context.environment === "preview" ? context.snapshotId : null,
    audienceKey,
    locale,
    pageDraft: context.pageDraft,
    audienceRefused: false,
    localeInvalid,
  };
}

/**
 * The `GetSchemaOptions` fragment for a resolved view. Kept separate from the resolver so the route reads
 * as "authorize, resolve, pass" and the environment switch exists in exactly one place.
 */
export function previewSchemaOptions(view: PreviewRequestView): {
  locale?: string;
  preview: { audienceKey: string } | null;
  previewEnvironment?: "preview";
  previewSnapshotId?: string | null;
  previewPageDraft?: PreviewPageDraft;
} {
  return {
    ...(view.locale ? { locale: view.locale } : {}),
    preview: view.audienceKey ? { audienceKey: view.audienceKey } : null,
    ...(view.environment === "preview"
      ? { previewEnvironment: "preview" as const, previewSnapshotId: view.snapshotId }
      : {}),
    ...(view.pageDraft ? { previewPageDraft: view.pageDraft } : {}),
  };
}
