import { formatApiError } from "../../lib/api";
import { renderPublicForm, submitPublicForm } from "../forms-api";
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
    const result = await renderPublicForm(slug);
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
    });
    setState(FORM_STATE.status, {
      status: "success",
      submissionId: result.submissionId,
    } satisfies FormSubmitState);
  } catch (err) {
    setState(FORM_STATE.status, {
      status: "error",
      message: formatApiError(err),
    } satisfies FormSubmitState);
  }
};

export const formsActions = { loadPublicForm, submitForm };
