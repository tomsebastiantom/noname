/**
 * How a form was opened (RFC-FORM-003 §5.1) — the *presentation* half of distribution, and nothing else.
 *
 * The RFC's program rule 2 is that every entry point posts to the same `forms.submit`; the mode therefore must not
 * reach validation, fields or endings. It changes exactly two navigation decisions, and both are listed here so the
 * component has no hidden branch:
 *
 * - a success redirect. In an iframe, `location.assign` would navigate the *embedded* frame to the tenant's thank-you
 *   page — inside the operator's page. The embed posts the URL to the parent instead, and the snippet the operator
 *   pastes contains the matching listener.
 * - a payment redirect. Checkout pages refuse to be framed, so an embedded form opens the provider in a tab; a
 *   canonical page navigates to it as it always has.
 *
 * The popup is the embed plus a way to dismiss itself: a window opened by script may close itself, an iframe may not.
 */

export type FormEntryMode = "page" | "embed" | "popup";

/** The query key the server's distribution descriptor uses. One key, three values, one route. */
export const FORM_MODE_QUERY = "mode";

export interface FormPresentation {
  mode: FormEntryMode;
  /** True for `embed` and `popup`: the form is rendered inside someone else's page. */
  embedded: boolean;
  /** True for `popup`: the form may close its own window. */
  popup: boolean;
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

/** A success navigation: go there, or tell the parent page to. */
export type FormNavigation =
  | { kind: "assign"; url: string }
  | { kind: "post-message"; message: { type: "noname.form.redirect"; url: string } };

/**
 * Where a submitted form's success redirect goes. `page` navigates; an embedded form asks its host to, so the
 * operator's page keeps control of what happens after a response.
 */
export function successNavigation(presentation: FormPresentation, url: string): FormNavigation {
  if (!presentation.embedded) return { kind: "assign", url };
  return { kind: "post-message", message: { type: "noname.form.redirect", url } };
}

/** How a payment redirect is followed: a new tab when framed (a checkout page cannot be framed), else navigate. */
export function paymentNavigation(presentation: FormPresentation): "assign" | "open-tab" {
  return presentation.embedded ? "open-tab" : "assign";
}

/** Whether the success screen offers a "Close" button (only a script-opened window can close itself). */
export function canCloseWindow(presentation: FormPresentation): boolean {
  return presentation.popup;
}
