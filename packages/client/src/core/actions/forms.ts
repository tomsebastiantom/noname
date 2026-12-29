import { formatApiError } from "../../lib/api";
import { getAppLocation } from "../../platform/app-navigation";
import { appQueryValue } from "../../platform/app-url-state";
import {
  FormSubmissionError,
  renderPublicForm,
  requestUploadTicket,
  submitPublicForm,
  type UploadTicketInput,
  unlockFormPassword,
} from "../forms-api";
import {
  FORM_CONTROL_KEYS,
  FORM_STATE,
  type FormAccessState,
  type FormRenderState,
  type FormSubmitState,
  formUploadTicketStatePath,
} from "../forms-state";
import type { CatalogActionHandler } from "./types";

/**
 * The password gate's session at mount (RFC-FORM-003 §5.3).
 *
 * `loadPublicForm` is the only caller: a gated form's render answers the gate page, so the action asks the origin
 * whether the browser's cookie already unlocks it (the unlock route's cookie-only branch) and re-renders with the
 * token when it does. That is what makes a reload inside the TTL quiet — and it is why the client keeps no copy of the
 * token of its own: the cookie is the durable one, the action's state the working one.
 *
 * **Only "not unlocked" is treated as "no cookie".** A 401 with `FORM_PASSWORD_REQUIRED` means exactly that, and the
 * gate page is the answer. Anything else (a 5xx, a network failure, a contract violation) is a real fault: swallowing
 * it would show a password box to a visitor whose unlock endpoint is broken, and hide the fault from the operator. It
 * propagates, and `loadPublicForm`'s catch turns it into the render's error state.
 */
async function resumeAccess(slug: string, setState: SetFormState): Promise<string | undefined> {
  try {
    const grant = await unlockFormPassword(slug);
    setState(FORM_STATE.access, {
      token: grant.accessToken,
      expiresAt: grant.expiresAt,
    } satisfies FormAccessState);
    return grant.accessToken;
  } catch (err) {
    if (err instanceof FormSubmissionError && err.code === "FORM_PASSWORD_REQUIRED") {
      return undefined;
    }
    throw err;
  }
}

type SetFormState = (path: string, value: unknown) => void;

/** Load a published form definition for `FormBlock` (anonymous, publishable key). */
const loadPublicForm: CatalogActionHandler = async (params, setState, state) => {
  const slug =
    typeof params === "object" && params !== null && "slug" in params ? params.slug : null;
  if (typeof slug !== "string" || slug.length === 0) {
    setState(FORM_STATE.render, {
      status: "error",
      message: "Form slug is missing",
    } satisfies FormRenderState);
    return;
  }
  // A caller may hand the token explicitly (the gate's unlock, immediately after it succeeds); otherwise the working
  // copy is whatever this session already holds.
  const explicit =
    typeof params === "object" && params !== null && "accessToken" in params
      ? params.accessToken
      : undefined;
  const access = (state.formAccess ?? {}) as FormAccessState;
  let token = typeof explicit === "string" ? explicit : access.token;

  setState(FORM_STATE.render, { status: "loading" } satisfies FormRenderState);
  try {
    // Labels are localized server-side; the browser only says which locale it wants.
    let result = await renderPublicForm(slug, pageLocale(), token);
    if (result.closed && result.reason === "password") {
      // Either no token yet, or one that has expired: one silent attempt against the cookie, then the gate page.
      token = await resumeAccess(slug, setState);
      if (token) result = await renderPublicForm(slug, pageLocale(), token);
    }
    if (result.closed) {
      setState(FORM_STATE.render, {
        status: "closed",
        message: result.message ?? undefined,
        // Archived (the operator's manual pause), capped (the response rule) and password-gated forms are all pages
        // instead of a form; the reason travels so the surface can say which one — and so a gated page renders a
        // password form rather than the operator's "no longer accepting responses" sentence.
        closedReason: result.reason,
      } satisfies FormRenderState);
      return;
    }
    setState(FORM_STATE.render, {
      status: "ready",
      formId: result.form.formId,
      version: result.form.version,
      definition: result.form.definition,
      // The capture settings travel with the render: the notice (and its retention) and the captcha. Dropping them
      // is how the first version captured partial answers without ever telling the visitor.
      capture: result.capture,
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
 * Trade the password for an access token (RFC-FORM-003 §5.3).
 *
 * The success path writes the token into `/formAccess`; the gate component re-runs `loadPublicForm` with it as soon as
 * it sees one, so there is no second call site for "what happens after unlocking". A failure writes the reason the
 * origin gave — "that password is not correct" or "too many attempts" — never the value that was typed.
 */
const unlockForm: CatalogActionHandler = async (params, setState) => {
  const slug =
    typeof params === "object" && params !== null && "slug" in params ? params.slug : null;
  const password =
    typeof params === "object" && params !== null && "password" in params ? params.password : null;
  if (typeof slug !== "string" || slug.length === 0) return;
  if (typeof password !== "string" || password.length === 0) {
    setState(FORM_STATE.access, {
      error: "Enter the password to continue.",
    } satisfies FormAccessState);
    return;
  }
  setState(FORM_STATE.access, { pending: true } satisfies FormAccessState);
  try {
    const grant = await unlockFormPassword(slug, password);
    setState(FORM_STATE.access, {
      token: grant.accessToken,
      expiresAt: grant.expiresAt,
    } satisfies FormAccessState);
  } catch (err) {
    setState(FORM_STATE.access, {
      error: formatApiError(err),
    } satisfies FormAccessState);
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
  // The captcha widget's token rides in form state (it is a control key, stripped by the server); a form that
  // requires a captcha and gets no token is refused by the stack rather than silently accepted.
  const captchaToken =
    typeof answers[FORM_CONTROL_KEYS.captcha] === "string"
      ? (answers[FORM_CONTROL_KEYS.captcha] as string)
      : undefined;
  // The gate's token is not an answer and not a control key: it rides in the action's own state (§5.3).
  const accessToken = ((state.formAccess ?? {}) as FormAccessState).token;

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
      control: {
        ...control,
        clientKey,
        ...(captchaToken === undefined ? {} : { captchaToken }),
      },
      ...(accessToken === undefined ? {} : { accessToken }),
      meta: submissionMeta(),
    });
    // The server's ending and computed values are authoritative: the renderer shows these, not its own preview
    // (RFC-FORM-002 §4.1 — if they disagree, the server wins and the visitor sees the server's figure). The payment
    // block travels too: a paid submit without its redirect is a dead end.
    setState(FORM_STATE.status, {
      status: "success",
      submissionId: result.submissionId,
      ending: result.ending,
      computed: result.computed,
      ...(result.payment === undefined ? {} : { payment: result.payment }),
    } satisfies FormSubmitState);
  } catch (err) {
    // A stale branch is recoverable by reloading, and the visitor cannot fix it field by field.
    const staleBranch = err instanceof FormSubmissionError && err.code === "HIDDEN_FIELD_ANSWERED";
    // A gate that expired while the visitor was typing: the reload path re-asks for the password, which is the only
    // way forward, so the message says so rather than "submit failed".
    const gateExpired = err instanceof FormSubmissionError && err.code === "FORM_PASSWORD_REQUIRED";
    setState(FORM_STATE.status, {
      status: "error",
      message: formatApiError(err),
      reloadRequired: staleBranch || gateExpired,
    } satisfies FormSubmitState);
  }
};

/**
 * Ask for one signed-upload ticket and write the grant to state (RFC-FORM-003 §3.2).
 *
 * Everything in the request is JSON-serializable; the binary body is not, so the PUT stays in the field's transport
 * (documented exception in `field-file.tsx`). The grant is keyed by the caller's request id so two fields uploading at
 * once cannot read each other's ticket.
 */
const requestFormUploadTicket: CatalogActionHandler = async (params, setState) => {
  const { requestId, ...ask } = (params ?? {}) as UploadTicketInput & { requestId?: string };
  if (!requestId) throw new Error("requestFormUploadTicket requires requestId");
  const grant = await requestUploadTicket(ask);
  setState(formUploadTicketStatePath(requestId), grant);
};

/**
 * Attribution for the submission row: where it was sent from, in what language, and which campaign brought the
 * visitor. It is deliberately small — no answers, no identity — and it is what makes the admin's "page, locale, UTM"
 * columns mean something.
 */
/** The visitor's preferred locale: an explicit `?lang=` wins, then the browser language. */
export function pageLocale(): string {
  if (typeof window === "undefined") return "en";
  const requested = appQueryValue(getAppLocation(), "lang")?.trim();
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
  const location = getAppLocation();
  const params = new URLSearchParams(location.search);
  const utm: Record<string, string> = {};
  for (const [key, value] of params) {
    if (key.startsWith("utm_") && value) utm[key.slice(4)] = value.slice(0, 200);
  }
  return {
    page: location.pathname,
    locale: navigator.language,
    referrer: document.referrer || undefined,
    utm: Object.keys(utm).length > 0 ? utm : undefined,
  };
}

export const formsActions = {
  loadPublicForm,
  submitForm,
  unlockForm,
  requestFormUploadTicket,
};
