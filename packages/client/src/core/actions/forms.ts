import { formatApiError } from "../../lib/api";
import { FormSubmissionError, renderPublicForm, submitPublicForm } from "../forms-api";
import { FORM_STATE, type FormRenderState, type FormSubmitState } from "../forms-state";
import type { CatalogActionHandler } from "./types";

/** Load a published form definition for `FormBlock` (anonymous, publishable key). */
const loadPublicForm: CatalogActionHandler = async (params, setState) => {
  const slug =
    typeof params === "object" && params !== null && "slug" in params ? params.slug : null;
  if (typeof slug !== "string" || slug.length === 0) {
    setState(FORM_STATE.render, {
      status: "error",
      message: "Form slug is missing",
    } satisfies FormRenderState);
    return;
  }

  setState(FORM_STATE.render, { status: "loading" } satisfies FormRenderState);
  try {
    // Labels are localized server-side; the browser only says which locale it wants.
    const result = await renderPublicForm(slug, pageLocale());
    if (result.closed) {
      setState(FORM_STATE.render, {
        status: "closed",
        message: result.message ?? undefined,
      } satisfies FormRenderState);
      return;
    }
    setState(FORM_STATE.render, {
      status: "ready",
      formId: result.form.formId,
      version: result.form.version,
      definition: result.form.definition,
    } satisfies FormRenderState);
    // A fresh render starts from empty answers and a clean status.
    setState(FORM_STATE.answers, {});
    setState(FORM_STATE.status, { status: "idle" } satisfies FormSubmitState);
  } catch (err) {
    setState(FORM_STATE.render, {
      status: "error",
      message: formatApiError(err),
    } satisfies FormRenderState);
  }
};

/**
 * Submit the answers bound at `/form`.
 *
 * Answers are read from state (not from params) so the handler can never accept a different set than the one the
 * visitor sees. The definition the client validated against is the same `formVersion` sent here; the server pins the
 * snapshot by that version, so a form republished mid-session cannot reinterpret the answers.
 */
const submitForm: CatalogActionHandler = async (params, setState, state) => {
  const { formId, formVersion, slug, control } = (params ?? {}) as {
    formId?: string;
    formVersion?: number;
    slug?: string;
    control?: { honeypot: string; elapsedMs: number; clientKey: string };
  };
  const answers = (state.form ?? {}) as Record<string, unknown>;
  const clientKey = control?.clientKey ?? `k-${Date.now()}`;

  if (!formId || typeof formVersion !== "number" || !control) {
    setState(FORM_STATE.status, {
      status: "error",
      message: "Form is not ready to submit",
    } satisfies FormSubmitState);
    return;
  }

  setState(FORM_STATE.status, { status: "idle" } satisfies FormSubmitState);
  try {
    const result = await submitPublicForm({
      formId,
      formVersion,
      answers,
      slug,
      control: { ...control, clientKey },
      meta: submissionMeta(),
    });
    // The server's ending and computed values are authoritative: the renderer shows these, not its own preview
    // (RFC-FORM-002 §4.1 — if they disagree, the server wins and the visitor sees the server's figure).
    setState(FORM_STATE.status, {
      status: "success",
      submissionId: result.submissionId,
      ending: result.ending,
      computed: result.computed,
    } satisfies FormSubmitState);
  } catch (err) {
    // A stale branch is recoverable by reloading, and the visitor cannot fix it field by field.
    const staleBranch = err instanceof FormSubmissionError && err.code === "HIDDEN_FIELD_ANSWERED";
    setState(FORM_STATE.status, {
      status: "error",
      message: formatApiError(err),
      reloadRequired: staleBranch,
    } satisfies FormSubmitState);
  }
};

/**
 * Attribution for the submission row: where it was sent from, in what language, and which campaign brought the
 * visitor. It is deliberately small — no answers, no identity — and it is what makes the admin's "page, locale, UTM"
 * columns mean something.
 */
/** The visitor's preferred locale: an explicit `?lang=` wins, then the browser language. */
export function pageLocale(): string {
  if (typeof window === "undefined") return "en";
  const requested = new URLSearchParams(window.location.search).get("lang")?.trim();
  if (requested) return requested;
  return navigator.language || "en";
}

function submissionMeta(): {
  page?: string;
  locale?: string;
  referrer?: string;
  utm?: Record<string, string>;
} {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const utm: Record<string, string> = {};
  for (const [key, value] of params) {
    if (key.startsWith("utm_") && value) utm[key.slice(4)] = value.slice(0, 200);
  }
  return {
    page: window.location.pathname,
    locale: navigator.language,
    referrer: document.referrer || undefined,
    utm: Object.keys(utm).length > 0 ? utm : undefined,
  };
}

export const formsActions = { loadPublicForm, submitForm };
