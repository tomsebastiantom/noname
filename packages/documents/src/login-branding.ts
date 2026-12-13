import { brandingRoleOf } from "@noname/catalog/capabilities";

/**
 * Login layout branding contract — the one place that knows which elements of the shared login spec carry
 * tenant branding.
 *
 * Used by: @noname/server (edge response injection), @noname/client (admin branding editor).
 *
 * The login spec is shared product UI; branding is data overlaid on it before the response (see
 * `packages/server/src/domains/edge/service.ts`). Keeping the element/prop mapping here is what stops the
 * operator preview and the visitor page from drifting apart.
 *
 * Patch semantics, per key: absent leaves the spec's current value, `null` clears it, a string sets it.
 */

export const LOGIN_AUTH_TYPE = "AuthLayout";
export const LOGIN_FORM_TYPE = "LoginForm";

export type LoginLayout = "centered" | "split";

/** The sentences a sign-in failure can render. Each key is a code the client classifies, so a store edits wording, never logic. */
export const LOGIN_ERROR_KEYS = ["refused", "sessionExpired", "unreachable", "generic"] as const;
export type LoginErrorKey = (typeof LOGIN_ERROR_KEYS)[number];
export type LoginErrorCopy = Partial<Record<LoginErrorKey, string | null>>;

export interface LoginBrandingPatch {
  layout?: LoginLayout;
  brandTitle?: string | null;
  brandSubtitle?: string | null;
  /** LoginForm view chrome: `props.views.login.title`. */
  title?: string | null;
  /** LoginForm view chrome: `props.views.login.description`. */
  subtitle?: string | null;
  logoUrl?: string | null;
  footerText?: string | null;
  /** LoginForm failure copy: `props.messages.errors.<key>`. Absent keeps the product sentence, `null` clears it. */
  errors?: LoginErrorCopy;
}

/** Raw branding values read off a spec. `null` means the spec does not set that value. */
export interface LoginBrandingValues {
  layout: LoginLayout | null;
  brandTitle: string | null;
  brandSubtitle: string | null;
  title: string | null;
  subtitle: string | null;
  logoUrl: string | null;
  footerText: string | null;
  errors: Record<LoginErrorKey, string | null>;
}

export interface LoginBrandingOverlay {
  spec: Record<string, unknown>;
  /** The spec contains the login elements branding targets — false means the overlay did nothing. */
  matched: boolean;
  /** At least one value differs from what the spec already had. Unchanged specs are returned as-is. */
  applied: boolean;
}

type Element = Record<string, unknown> & { type?: unknown; props?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function elementsOf(spec: Record<string, unknown>): Record<string, unknown> | null {
  const elements = spec.elements;
  return isRecord(elements) ? elements : null;
}

function brandingKind(type: unknown): "auth" | "form" | null {
  return brandingRoleOf(typeof type === "string" ? type : null);
}

/** Returns the changed props, or `null` when every patch value already matched. */
function patchedProps(
  props: Record<string, unknown>,
  patch: LoginBrandingPatch,
  kind: "auth" | "form",
): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...props };
  let changed = false;

  const setProp = (key: string, value: unknown) => {
    if (value === undefined || Object.is(props[key], value)) return;
    next[key] = value;
    changed = true;
  };

  if (kind === "auth") {
    setProp("layout", patch.layout);
    setProp("brandTitle", patch.brandTitle);
    setProp("brandSubtitle", patch.brandSubtitle);
    return changed ? next : null;
  }

  setProp("logoUrl", patch.logoUrl);
  setProp("footerText", patch.footerText);

  // Failure copy: the store's sentence wins per key; an absent key keeps the shipped one, `null` removes it so the
  // product default applies again. Same patch semantics as every other branding value, one level deeper.
  if (patch.errors) {
    const messages = isRecord(props.messages) ? { ...props.messages } : {};
    const currentErrors = isRecord(messages.errors) ? { ...messages.errors } : {};
    let errorsChanged = false;
    for (const key of LOGIN_ERROR_KEYS) {
      const value = patch.errors[key];
      if (value === undefined) continue;
      if (value === null) {
        if (key in currentErrors) {
          delete currentErrors[key];
          errorsChanged = true;
        }
        continue;
      }
      if (!Object.is(currentErrors[key], value)) {
        currentErrors[key] = value;
        errorsChanged = true;
      }
    }
    if (errorsChanged) {
      messages.errors = currentErrors;
      next.messages = messages;
      changed = true;
    }
  }

  if (patch.title !== undefined || patch.subtitle !== undefined) {
    const views = isRecord(props.views) ? { ...props.views } : {};
    const loginView = isRecord(views.login) ? { ...views.login } : {};
    let viewChanged = false;
    if (patch.title !== undefined && !Object.is(loginView.title, patch.title)) {
      loginView.title = patch.title;
      viewChanged = true;
    }
    if (patch.subtitle !== undefined && !Object.is(loginView.description, patch.subtitle)) {
      loginView.description = patch.subtitle;
      viewChanged = true;
    }
    if (viewChanged) {
      views.login = loginView;
      next.views = views;
      changed = true;
    }
  }

  return changed ? next : null;
}

/**
 * Overlay branding onto a login spec. The spec is cloned only when a value actually changes, so an unset
 * tenant branding is allocation-free.
 */
export function overlayLoginBranding(
  spec: Record<string, unknown>,
  patch: LoginBrandingPatch,
): LoginBrandingOverlay {
  const elements = elementsOf(spec);
  if (!elements) return { spec, matched: false, applied: false };

  let matched = false;
  let applied = false;
  const nextElements = { ...elements };

  for (const [id, element] of Object.entries(elements)) {
    if (!isRecord(element)) continue;
    const kind = brandingKind(element.type);
    if (!kind) continue;
    matched = true;

    const props = (element as Element).props;
    if (!isRecord(props)) continue;

    const nextProps = patchedProps(props, patch, kind);
    if (!nextProps) continue;
    nextElements[id] = { ...element, props: nextProps };
    applied = true;
  }

  return applied
    ? { spec: { ...spec, elements: nextElements }, matched, applied }
    : { spec, matched, applied };
}

/** Read the branding values a login spec currently carries (admin editor, tests). */
export function readLoginBranding(spec: Record<string, unknown>): LoginBrandingValues {
  const values: LoginBrandingValues = {
    layout: null,
    brandTitle: null,
    brandSubtitle: null,
    title: null,
    subtitle: null,
    logoUrl: null,
    footerText: null,
    errors: { refused: null, sessionExpired: null, unreachable: null, generic: null },
  };

  const elements = elementsOf(spec);
  if (!elements) return values;

  for (const element of Object.values(elements)) {
    if (!isRecord(element) || !isRecord(element.props)) continue;
    const props = element.props;

    if (brandingRoleOf(typeof element.type === "string" ? element.type : null) === "auth") {
      if (props.layout === "centered" || props.layout === "split") values.layout = props.layout;
      if (typeof props.brandTitle === "string") values.brandTitle = props.brandTitle;
      if (typeof props.brandSubtitle === "string") values.brandSubtitle = props.brandSubtitle;
    }

    if (brandingRoleOf(typeof element.type === "string" ? element.type : null) === "form") {
      if (typeof props.logoUrl === "string") values.logoUrl = props.logoUrl;
      if (typeof props.footerText === "string") values.footerText = props.footerText;
      const views = isRecord(props.views) ? props.views : {};
      const loginView = isRecord(views.login) ? views.login : {};
      if (typeof loginView.title === "string") values.title = loginView.title;
      if (typeof loginView.description === "string") values.subtitle = loginView.description;

      const messages = isRecord(props.messages) ? props.messages : {};
      const errors = isRecord(messages.errors) ? messages.errors : {};
      for (const key of LOGIN_ERROR_KEYS) {
        if (typeof errors[key] === "string") values.errors[key] = errors[key];
      }
    }
  }

  return values;
}
