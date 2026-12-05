/**
 * How a form was opened (RFC-FORM-003 §5.1) — the *presentation* half of distribution, and nothing else.
 *
 * The RFC's program rule 2 is that every entry point posts to the same `forms.submit`; the mode therefore must not
 * reach validation, fields or endings. It changes exactly two navigation decisions, and both are listed here so the
 * component has no hidden branch:
 *
 * - a success redirect. Inside a frame, `location.assign` would navigate the *embedded* document to the tenant's
 *   thank-you page inside the operator's page. The form posts the absolute URL to the host instead — and the iframe
 *   snippet ships the listener that navigates the host. A popup or the canonical page is top-level, so it navigates
 *   itself, exactly as before.
 * - a payment redirect. Checkout pages refuse to be framed, so a framed form opens the provider in a tab.
 *
 * Two safety rules live here rather than in JSX because they are the ones a reviewer should be able to read:
 *
 * - the message is posted **only when the document is actually framed** (`window.parent !== window`), so a popup never
 *   posts into nothing;
 * - the target origin is the **host page's own origin**, read from `document.referrer`. `"*"` would hand the tenant's
 *   redirect URL to whichever page framed the form, and a redirect URL can encode a session or a next-page hint.
 */

export type FormEntryMode = "page" | "embed" | "popup";

/** The query key the server's distribution descriptor uses. One key, three values, one route. */
export const FORM_MODE_QUERY = "mode";

/** The message type the iframe snippet listens for. */
export const FORM_REDIRECT_MESSAGE = "noname.form.redirect";

export interface FormPresentation {
  mode: FormEntryMode;
  /** True for `embed` and `popup`: the form is intended to be rendered inside someone else's page. */
  embedded: boolean;
  /** True for `popup`: the form may close its own window. */
  popup: boolean;
}

export interface NavigationContext {
  /** `window.parent !== window`: the one situation where the iframe must not navigate itself. */
  framed: boolean;
  /**
   * The embedding page's origin, taken from `document.referrer`. Our snippets send
   * `referrerpolicy="strict-origin-when-cross-origin"`, so a cross-origin frame sees the origin and nothing more.
   * `null` when the referrer is absent or unparseable — then no message is posted and the visible success screen is
   * the fallback.
   */
  hostOrigin: string | null;
}

/**
 * Reads the mode from a URL's search string. Anything unrecognised is the canonical page: a typo in a campaign URL
 * must never turn a shared link into a differently-behaving one.
 */
export function formPresentationFromSearch(search: string): FormPresentation {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const raw = params.get(FORM_MODE_QUERY);
  if (raw === "embed") return { mode: "embed", embedded: true, popup: false };
  if (raw === "popup") return { mode: "popup", embedded: true, popup: true };
  return { mode: "page", embedded: false, popup: false };
}

/** The origin of a referrer URL, or null when there is nothing trustworthy to post to. */
export function hostOriginFromReferrer(referrer: string | null | undefined): string | null {
  if (!referrer) return null;
  try {
    const url = new URL(referrer);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** A success navigation: go there, tell the host page, or (framed with no known host) do nothing. */
export type FormNavigation =
  | { kind: "assign"; url: string }
  | {
      kind: "post-message";
      message: { type: typeof FORM_REDIRECT_MESSAGE; url: string };
      /** The host page's origin — never `"*"`. */
      targetOrigin: string;
    }
  | { kind: "none"; reason: "framed-without-host-origin" };

/**
 * Where a submitted form's success redirect goes.
 *
 * The decision is about the **frame**, not the mode: a popup opened by script (`window.open`) is a top-level document,
 * and so is the canonical page, so both navigate themselves. Only a framed document hands the URL to its host.
 */
export function successNavigation(url: string, context: NavigationContext): FormNavigation {
  if (!context.framed) return { kind: "assign", url };
  if (!context.hostOrigin) return { kind: "none", reason: "framed-without-host-origin" };
  return {
    kind: "post-message",
    message: { type: FORM_REDIRECT_MESSAGE, url },
    targetOrigin: context.hostOrigin,
  };
}

/** How a payment redirect is followed: a new tab when framed (a checkout page cannot be framed), else navigate. */
export function paymentNavigation(context: NavigationContext): "assign" | "open-tab" {
  return context.framed ? "open-tab" : "assign";
}

/** Whether the success screen offers a "Close" button (only a script-opened window can close itself). */
export function canCloseWindow(presentation: FormPresentation): boolean {
  return presentation.popup;
}
