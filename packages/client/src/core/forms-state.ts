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
} as const;

export interface FormRenderState {
  status: "loading" | "ready" | "closed" | "error";
  formId?: string;
  version?: number;
  definition?: FormDefinition;
  message?: string;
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
  /** Set when the refusal is recoverable by reloading (a stale branch), so the block can say so plainly. */
  reloadRequired?: boolean;
}
