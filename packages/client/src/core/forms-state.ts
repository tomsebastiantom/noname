import type { RenderCaptureSettingsDto } from "@noname/contracts";
import type { FormDefinition, FormFieldError } from "@noname/documents";

/**
 * State paths used by the forms surface.
 *
 * `/form` holds the answers (one path per field key: `/form/<key>`), `/formRender` the loaded published form, and
 * `/formStatus` the submission outcome. Control keys (`__hp`, `__clientKey`, `__elapsedMs`) live under `/form` too
 * but are reserved — the server strips them and never treats them as answers.
 */
export const FORM_STATE = {
  answers: "/form",
  render: "/formRender",
  status: "/formStatus",
} as const;

export const FORM_CONTROL_KEYS = {
  honeypot: "__hp",
  clientKey: "__clientKey",
  /** The captcha widget's token (a control key: never an answer, stripped by the server). */
  captcha: "__captcha",
} as const;

export interface FormRenderState {
  status: "loading" | "ready" | "closed" | "error";
  formId?: string;
  version?: number;
  definition?: FormDefinition;
  /**
   * What the published form asked the renderer to do beyond the fields: the partial-capture notice (and its
   * retention) and the captcha the visitor must solve. Dropping this was how a form captured silently.
   */
  capture?: RenderCaptureSettingsDto;
  message?: string;
  /**
   * Why a closed form is closed (RFC-FORM-003 §5.3): the response cap (`closeAfter`) or the operator's manual pause
   * (`archived`). Both show the configured message; the reason is what the surface labels and what a walk asserts,
   * so "archived" can never be mistaken for a form that vanished.
   */
  closedReason?: "closeAfter" | "archived";
}

export interface FormSubmitState {
  status: "idle" | "success" | "error";
  submissionId?: string;
  message?: string;
  fieldErrors?: FormFieldError[];
  /** The server's authoritative ending for this submission (RFC-FORM-002 §5.2) — shown instead of a guess. */
  ending?: string | null;
  /** The server's computed values; the renderer's live figures are a preview of these. */
  computed?: Record<string, number>;
  /**
   * The checkout the server created, when the form has a price. `redirectUrl` is where the visitor pays; without it
   * a paid submit is a dead end (RFC-FORM-003 §3.3).
   */
  payment?: {
    provider: string | null;
    checkoutId: string | null;
    amountMinor: number;
    currency: string;
    redirectUrl: string | null;
  };
  /** Set when the refusal is recoverable by reloading (a stale branch), so the block can say so plainly. */
  reloadRequired?: boolean;
}
