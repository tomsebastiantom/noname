import { DomainError } from "../../kernel/errors/domain-error";

/**
 * A submission the form's own logic refuses.
 *
 * Distinct from `ValidationError` because the client can act on it: an answer to a field that is not visible under
 * the submitted data means the browser rendered a different branch than the server derived — a stale tab, a
 * hand-rolled POST or a bot. A distinct code lets the renderer say "this form changed, reload" instead of showing a
 * field-level message the visitor cannot fix (RFC-FORM-002 §3, §10.1).
 */
export class FormLogicError extends DomainError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message, code, 400, details);
    this.name = "FormLogicError";
  }

  /** Answers that were submitted for fields the server's own derivation says were not on screen. */
  static hiddenFieldAnswered(fields: string[]): FormLogicError {
    return new FormLogicError(
      "HIDDEN_FIELD_ANSWERED",
      `this form changed since it was opened (hidden answers: ${fields.join(", ")}) — reload and try again`,
      { fields },
    );
  }
}
