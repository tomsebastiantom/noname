import { useActions, useStateStore, useStateValue } from "@json-render/react";
import {
  evaluateForm,
  type FormDefinition,
  type FormField,
  type FormFieldError,
  formatComputedValue,
  isSafeRedirect,
  labelOf,
  pipeAnswers,
  resolveFieldLabel,
  validateFormSubmission,
} from "@noname/documents";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  FORM_CONTROL_KEYS,
  FORM_STATE,
  type FormAccessState,
  type FormRenderState,
  type FormSubmitState,
} from "../forms-state";
import { partialNoticeText } from "./forms/capture-model";
import {
  canCloseWindow,
  formPresentationFromSearch,
  hostOriginFromReferrer,
  type NavigationContext,
  paymentNavigation,
  successNavigation,
} from "./forms/distribution-model";
import { FormPasswordGate } from "./forms/FormPasswordGate";
import {
  CheckboxControl,
  ChoiceGroupControl,
  ConsentControl,
  type ConsentValue,
  DateControl,
  HoneypotControl,
  LongTextControl,
  PhoneControl,
  RatingControl,
  SelectControl,
  TextControl,
  UrlControl,
} from "./forms/field-controls";
import { FieldFile, fileFieldProps } from "./forms/field-file";
import { FieldPayment, paymentFieldProps } from "./forms/field-payment";
import { buildPages, fieldAnswers, pageIndexOf, pruneHiddenAnswers } from "./forms/render-model";
import { useMountAction } from "./MountAction";
import type { ComponentCtx } from "./types";

export interface FormBlockProps {
  /** Explicit form slug. Omit (null) when `slugFromPath` is set. */
  formSlug?: string | null;
  /** Derive the slug from the page URL: `/f/spring-intake` ? `spring-intake`. */
  slugFromPath?: boolean | null;
  submitLabel: string;
  submittingLabel: string;
  successMessage: string;
  errorMessage: string;
  loadingLabel: string;
  unavailableMessage: string;
  closedMessage: string;
  closeWindowLabel: string;
  stepProgressTemplate: string;
  captchaNotice: string;
  errorReloadRequiredTemplate: string;
  honeypotName?: string | null;
  backLabel: string;
  nextLabel: string;
  formPasswordProtectedMessage: string;
  formPasswordLabel: string;
  formPasswordTooShortTemplate: string;
  formPasswordCheckingLabel: string;
  formPasswordUnlockLabel: string;
  formFileTooManyTemplate: string;
  formFilePolicyTemplate: string;
  formFileUploadingLabel: string;
  formFileEmptyFailureMessage: string;
  formFileTooLargeFailureTemplate: string;
  formFileTypeFailureTemplate: string;
  formFileUnknownTypeLabel: string;
  formFileHashUnavailableFailureMessage: string;
  formFileTicketRefusedFailureFallback: string;
  formFilePutFailedStatusTemplate: string;
  formFilePutFailedMessage: string;
  formPaymentStateAwaitingLabel: string;
  formPaymentStatePaidLabel: string;
  formPaymentStateFailedLabel: string;
  formPaymentStateRefundedLabel: string;
  formPaymentContinueLabel: string;
  formHoneypotLabel: string;
  formUrlPlaceholder: string;
  formSelectPlaceholder: string;
}

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** Stable empty answer map for renders before the form store has written any answers. */
const EMPTY_ANSWERS: Record<string, unknown> = {};

/**
 * The form session: loads a published form by slug, renders its fields, and evaluates them with the *same*
 * `evaluateForm` the submit handler runs.
 *
 * The renderer derives visibility, required-when-visible, computed values, step navigation and the ending from
 * `(pinned definition, answers)` — exactly as the server does — so what the visitor sees and what the server records
 * are the same derivation, not two implementations that agree today. The server remains the authority: the submit
 * response carries its own ending and computed values, and the success screen shows those.
 */
export function FormBlock({ props }: ComponentCtx<FormBlockProps>) {
  const render = useStateValue<FormRenderState>(FORM_STATE.render);
  const submit = useStateValue<FormSubmitState>(FORM_STATE.status);
  const answers = useStateValue<Record<string, unknown>>(FORM_STATE.answers) ?? EMPTY_ANSWERS;
  const access = useStateValue<FormAccessState>(FORM_STATE.access) ?? {};
  const { execute } = useActions();
  const { set } = useStateStore();
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pageIndex, setPageIndex] = useState(0);
  const pendingFocus = useRef<string | null>(null);
  const mountedAt = useRef(Date.now());
  const clientKey = useRef<string>(createClientKey());

  const slug = useMemo(() => {
    if (props.formSlug) return props.formSlug;
    if (!props.slugFromPath || typeof window === "undefined") return "";
    const segments = window.location.pathname.split("/").filter(Boolean);
    return segments[segments.length - 1] ?? "";
  }, [props.formSlug, props.slugFromPath]);

  /**
   * How this form was opened (RFC-FORM-003 §5.1): the canonical page, an embed, or a popup. It changes two navigation
   * decisions and nothing else — the same slug, the same published revision, the same `forms.submit`. Read once: a
   * visitor who lands on `?mode=embed` stays embedded for the life of the page.
   */
  const presentation = useMemo(
    () =>
      typeof window === "undefined"
        ? formPresentationFromSearch("")
        : formPresentationFromSearch(window.location.search),
    [],
  );

  /**
   * Whether this document is inside a frame, and the only origin it may post to.
   *
   * `framed` is the real question the redirect logic asks — a popup opened with `window.open` is top-level even though
   * its mode says "popup". `document.referrer` gives the embedding page's origin because our iframe snippet sets
   * `referrerpolicy="strict-origin-when-cross-origin"`; when it is absent, nothing is posted and the success screen is
   * the fallback, because posting with `"*"` would hand the tenant's redirect URL to any framer.
   */
  const navigationContext = useMemo<NavigationContext>(
    () => ({
      framed: typeof window !== "undefined" && window.parent !== window,
      hostOrigin:
        typeof document === "undefined" ? null : hostOriginFromReferrer(document.referrer),
    }),
    [],
  );

  useMountAction(
    "loadPublicForm",
    useMemo(() => ({ slug }), [slug]),
  );

  /**
   * Once the gate is unlocked, reload the form with the token — **once per token**.
   *
   * The action writes `/formAccess/token` and this effect is the only place that reacts to it, so "what happens after
   * unlocking" has one implementation. The ref matters: a token the server rejects would leave the render on the gate
   * page, and re-running the load on every render would be a request loop against the origin.
   */
  const unlockedWith = useRef<string | null>(null);
  useEffect(() => {
    const token = access.token;
    if (!token) return;
    if (render?.status !== "closed" || render.closedReason !== "password") return;
    if (unlockedWith.current === token) return;
    unlockedWith.current = token;
    void execute({ action: "loadPublicForm", params: { slug, accessToken: token } });
  }, [access.token, render?.status, render?.closedReason, slug, execute]);

  const definition = render?.definition;
  const honeypotName = props.honeypotName ?? "__hp";

  // One evaluator: the renderer never re-implements a condition. `preview` mode reports no completeness errors while
  // the visitor is typing; the submit path runs the same function in `validate` mode.
  const evaluation = useMemo(
    () => (definition ? evaluateForm({ definition, data: answers, mode: "preview" }) : null),
    [definition, answers],
  );
  const pages = useMemo(
    () => (definition && evaluation ? buildPages(definition, evaluation) : []),
    [definition, evaluation],
  );
  const clampedPageIndex = pages.length === 0 ? 0 : Math.min(pageIndex, pages.length - 1);
  const requiredKeys = useMemo(() => new Set(evaluation?.required ?? []), [evaluation?.required]);

  const prunedAnswers = useMemo(() => {
    if (!definition || !evaluation) return null;
    // An answer that hides another field must not be submitted for it; pruning here keeps the visitor's state and
    // the payload the same thing.
    return pruneHiddenAnswers(
      answers,
      evaluation.visible,
      definition.fields.map((field) => field.key),
    );
  }, [answers, definition, evaluation]);

  // `prunedAnswers` reports whether anything actually changed: once the hidden keys are gone the next derivation
  // reports `changed: false`, so writing the pruned map cannot loop with the state it writes.
  useEffect(() => {
    if (!prunedAnswers?.changed) return;
    set(FORM_STATE.answers, prunedAnswers.answers);
  }, [prunedAnswers, set]);

  useEffect(() => {
    if (pages.length === 0) return;
    if (pageIndex > pages.length - 1) setPageIndex(pages.length - 1);
  }, [pages.length, pageIndex]);

  const redirectTo = useMemo(() => {
    if (submit?.status !== "success" || !definition) return null;
    const ending = definition.endings?.find((candidate) => candidate.key === submit.ending);
    const target = ending?.redirectPath ?? definition.settings?.successRedirect ?? null;
    // Re-checked at the point of navigation as well as at publish: a `javascript:` or open-redirect payload must not
    // be followed even if a definition got past the gate.
    return target && isSafeRedirect(target) ? target : null;
  }, [submit?.status, submit?.ending, definition]);

  // A paid form's success is not the end: the visitor pays on the provider's page, and the URL in the submit result
  // is the only way there (RFC-FORM-003 §3.3). `isSafeRedirect` does not apply — it is the provider's absolute URL,
  // which the server obtained from the provider, not from the visitor.
  const payAt = useMemo(
    () => (submit?.status === "success" ? (submit.payment?.redirectUrl ?? null) : null),
    [submit?.status, submit?.payment?.redirectUrl],
  );

  // Focus after the page change has rendered: the target field does not exist in the DOM before that.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per page change, reading the latest ref
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    focusField(target);
  }, [clampedPageIndex]);

  useEffect(() => {
    if (!redirectTo || typeof window === "undefined") return;
    // The definition restricts a redirect to a same-origin path; a framed form's host is a different origin, so the
    // message carries the absolute URL (the iframe's own origin is the tenant's).
    const absolute = new URL(redirectTo, window.location.origin).href;
    const navigation = successNavigation(absolute, navigationContext);
    if (navigation.kind === "assign") {
      window.location.assign(navigation.url);
      return;
    }
    if (navigation.kind === "post-message") {
      // Framed: the host page navigates itself (its snippet ships the listener). The target origin is the host's own,
      // never `"*"`.
      window.parent?.postMessage(navigation.message, navigation.targetOrigin);
    }
    // `none`: framed with no known host origin — the visible success screen is what the visitor gets, which is
    // honest; posting into the dark or to `"*"` would not be.
  }, [redirectTo, navigationContext]);

  // The provider's page, after the submit created (or found) the checkout. Same rule as the ending redirect: the URL
  // came from the server, so it is followed; a blocked navigation still shows the link above.
  useEffect(() => {
    if (!payAt || typeof window === "undefined") return;
    if (paymentNavigation(navigationContext) === "open-tab") {
      // Checkout pages refuse to be framed, so a framed form opens the provider outside the frame.
      window.open(payAt, "_blank", "noopener,noreferrer");
      return;
    }
    window.location.assign(payAt);
  }, [payAt, navigationContext]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!definition || !render?.formId || !render.version) return;

    const data = fieldAnswers(
      answers,
      definition.fields.map((field) => field.key),
    );

    // The same evaluator the server runs, in its validating mode: visibility, required-when-visible and an answer to
    // a field that is not on screen. Client-side completeness is UX; the server decides again.
    const check = evaluateForm({ definition, data, mode: "validate" });
    if (check.errors.length > 0) {
      fail(check.errors);
      return;
    }
    const visibleDefinition: FormDefinition = {
      ...definition,
      fields: definition.fields.filter((field) => check.visible.includes(field.key)),
    };
    const shape = validateFormSubmission(visibleDefinition, data);
    if (!shape.valid) {
      fail(shape.errors);
      return;
    }

    setErrors({});
    setPending(true);
    try {
      await execute({
        action: "submitForm",
        params: {
          formId: render.formId,
          formVersion: render.version,
          slug,
          control: {
            honeypot:
              typeof answers[FORM_CONTROL_KEYS.honeypot] === "string"
                ? answers[FORM_CONTROL_KEYS.honeypot]
                : "",
            elapsedMs: Date.now() - mountedAt.current,
            clientKey: clientKey.current,
          },
        },
      });
    } catch {
      set(FORM_STATE.status, {
        status: "error",
        message: props.errorMessage,
      } satisfies FormSubmitState);
    } finally {
      setPending(false);
    }
  }

  function fail(fieldErrors: FormFieldError[]) {
    setErrors(toErrorMap(fieldErrors));
    set(FORM_STATE.status, {
      status: "error",
      message: props.errorMessage,
      fieldErrors,
    } satisfies FormSubmitState);

    // The error may be on a page the visitor is not looking at (submit validates the whole form, one page is
    // rendered). Navigate to it first, then focus — a focus call against a field that is not in the DOM does
    // nothing, which is how a multi-step form "fails silently".
    const first = fieldErrors.find((error) => error.field);
    if (!first?.field) return;
    const targetPage = pageIndexOf(pages, first.field);
    if (targetPage >= 0 && targetPage !== clampedPageIndex) {
      pendingFocus.current = first.field;
      setPageIndex(targetPage);
      return;
    }
    focusField(first.field);
  }

  if (render?.status === "error") {
    return (
      <p className="text-sm text-muted-foreground">{render.message ?? props.unavailableMessage}</p>
    );
  }
  if (render?.status === "closed") {
    // §5.3's closed page. Three reasons share one slot: an archived form (the operator's manual pause), a capped or
    // dated one, and the **password gate** — which renders a password form instead of the operator's sentence, because
    // the form is live and the visitor can still get to it. `data-close-reason` is present only when the server named
    // one: a surface must not invent "closeAfter" for a reason it never received.
    if (render.closedReason === "password") {
      return (
        <FormPasswordGate
          message={render.message ?? null}
          error={access.error ?? null}
          pending={access.pending === true}
          labels={props}
          onSubmit={(password) => {
            void execute({ action: "unlockForm", params: { slug, password } });
          }}
        />
      );
    }
    return (
      <p className="text-sm text-muted-foreground" data-close-reason={render.closedReason}>
        {render.message ?? props.closedMessage}
      </p>
    );
  }
  if (!definition) {
    return <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>;
  }

  if (submit?.status === "success") {
    const ending = definition.endings?.find((candidate) => candidate.key === submit.ending);
    const title = ending ? resolveFieldLabel(ending.title, undefined) : null;
    const body = ending?.body
      ? pipeAnswers(resolveFieldLabel(ending.body, undefined), answers)
      : (definition.settings?.successMessage ?? props.successMessage);
    const totals = submittedTotals(definition, submit, answers);
    return (
      <div className="space-y-2 rounded-md border border-border p-6" role="status">
        {title ? <h3 className="text-base font-semibold">{title}</h3> : null}
        <p className="text-sm">{body}</p>
        {totals.length > 0 ? (
          <dl className="space-y-1 pt-2 text-sm">
            {totals.map((row) => (
              <div key={row.key} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="font-medium">{row.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {payAt ? (
          // A real link as well as the redirect: a blocked navigation still leaves the visitor a way to pay.
          <p className="text-sm">
            <a className="underline" href={payAt} rel="noreferrer noopener">
              {props.formPaymentContinueLabel}
            </a>
          </p>
        ) : null}
        {canCloseWindow(presentation) ? (
          // Popup entry (RFC-FORM-003 §5.1): a window opened by script may close itself, so the visitor gets a way
          // out that does not leave the host's page in a half-finished state.
          <Button type="button" variant="outline" onClick={() => window.close()}>
            {props.closeWindowLabel}
          </Button>
        ) : null}
      </div>
    );
  }

  const currentPage = pages[clampedPageIndex] ?? null;
  const currentKeys = new Set(currentPage?.fieldKeys ?? evaluation?.visible ?? []);
  const shownFields = definition.fields.filter((field) => currentKeys.has(field.key));
  // Rendered once above the fields, never per field: one visible statement, not a decoration on each question.
  const notice = render.capture?.partial.enabled ? partialNoticeText(render.capture) : null;
  const captcha = render.capture?.captcha ?? null;
  const liveTotals = (definition.computed ?? [])
    .filter((entry) => entry.showToRespondent === true)
    .filter((entry) => evaluation && Object.hasOwn(evaluation.computed, entry.key))
    .map((entry) => ({
      key: entry.key,
      label: labelOf(entry),
      value: formatComputedValue(
        evaluation?.computed[entry.key] ?? 0,
        entry.format,
        answers,
        undefined,
      ),
    }));
  const isLastPage = pages.length <= 1 || clampedPageIndex >= pages.length - 1;
  // Errors that live on a page the visitor is not looking at: without this line a multi-step submit looks like it
  // did nothing (the inline message is rendered next to a field that is not on screen).
  const offPageErrors = (submit?.status === "error" ? (submit.fieldErrors ?? []) : []).filter(
    (error) => error.field !== "" && !currentKeys.has(error.field),
  );
  const pageTitleOf = (key: string): string | null => {
    const page = pages.find((candidate) => candidate.fieldKeys.includes(key));
    return page?.title ?? null;
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => void onSubmit(event)}
      noValidate
      data-form-slug={slug}
      data-form-mode={presentation.mode}
    >
      {definition.title ? <h2 className="text-lg font-semibold">{definition.title}</h2> : null}
      {definition.description ? (
        <p className="text-sm text-muted-foreground">{definition.description}</p>
      ) : null}

      {notice ? (
        // The sentence the RFC requires when partial capture is on (§5.2 rule 1). A visitor who cannot see that
        // their half-finished answers are kept has not consented to it.
        <p className="text-xs text-muted-foreground" role="note" data-capture="partial">
          {notice}
        </p>
      ) : null}

      {pages.length > 1 ? (
        <p className="text-xs text-muted-foreground">
          {currentPage?.title ?? ""} ·{" "}
          {fillTemplate(props.stepProgressTemplate, {
            step: clampedPageIndex + 1,
            steps: pages.length,
          })}
        </p>
      ) : null}

      {shownFields.map((field) => (
        <BoundField
          key={field.key}
          field={field}
          error={errors[field.key]}
          required={requiredKeys.has(field.key)}
          formId={render.formId ?? ""}
          formVersion={render.version ?? 0}
          clientKey={clientKey.current}
          labels={props}
        />
      ))}

      {liveTotals.length > 0 ? (
        <dl className="space-y-1 rounded-md border border-border bg-muted/30 p-3 text-sm">
          {liveTotals.map((row) => (
            <div key={row.key} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="font-medium" data-computed={row.key}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      <BoundControl path={`${FORM_STATE.answers}/${FORM_CONTROL_KEYS.honeypot}`}>
        {(value, onChange) => (
          <HoneypotControl
            name={honeypotName}
            label={props.formHoneypotLabel}
            value={typeof value === "string" ? value : ""}
            onChange={onChange}
          />
        )}
      </BoundControl>

      {captcha ? (
        // The captcha slot. The token is written into `/form/__captcha` by the provider's widget (a control key, so
        // the server strips it from the answers) and the submit passes it as `captchaToken`. A form that requires a
        // captcha cannot be published where no verifier is configured, so this slot never appears in a deployment
        // that cannot check it.
        <BoundControl path={`${FORM_STATE.answers}/${FORM_CONTROL_KEYS.captcha}`}>
          {() => (
            <p className="text-xs text-muted-foreground" data-captcha-provider={captcha.provider}>
              {props.captchaNotice}
            </p>
          )}
        </BoundControl>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {clampedPageIndex > 0 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => setPageIndex(Math.max(clampedPageIndex - 1, 0))}
          >
            {props.backLabel}
          </Button>
        ) : null}
        {isLastPage ? (
          <Button type="submit" disabled={pending}>
            {pending ? props.submittingLabel : props.submitLabel}
          </Button>
        ) : (
          <Button type="button" onClick={() => setPageIndex(clampedPageIndex + 1)}>
            {props.nextLabel}
          </Button>
        )}
      </div>

      {submit?.status === "error" ? (
        <div className="space-y-1 text-sm text-destructive" role="alert">
          <p>
            {submit.reloadRequired
              ? fillTemplate(props.errorReloadRequiredTemplate, {
                  message: submit.message ?? props.errorMessage,
                })
              : (submit.message ?? props.errorMessage)}
          </p>
          {offPageErrors.length > 0 ? (
            <ul className="list-inside list-disc text-xs">
              {offPageErrors.map((error) => (
                <li key={`${error.field}-${error.code}`}>
                  {pageTitleOf(error.field) ? `${pageTitleOf(error.field)} · ` : ""}
                  {error.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

/** The server's computed values for a submitted response, labelled and formatted like the live preview. */
function submittedTotals(
  definition: FormDefinition,
  submit: FormSubmitState,
  answers: Record<string, unknown>,
): { key: string; label: string; value: string }[] {
  const computed = submit.computed ?? {};
  return (definition.computed ?? [])
    .filter((entry) => entry.showToRespondent === true && Object.hasOwn(computed, entry.key))
    .map((entry) => ({
      key: entry.key,
      label: labelOf(entry),
      // The answers travel with the value: a money format resolves its currency from another answer, and passing
      // `{}` here silently dropped it on the success screen.
      value: formatComputedValue(computed[entry.key] ?? 0, entry.format, answers, undefined),
    }));
}

function createClientKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function toErrorMap(errors: FormFieldError[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const error of errors) if (error.field) map[error.field] = error.message;
  return map;
}

/** Moves focus to a field's control, if it is on screen. A field on another step is not — see `fail`. */
function focusField(field: string): void {
  if (typeof document === "undefined") return;
  const node = document.querySelector<HTMLElement>(
    `[data-field-id="${CSS.escape(field)}"] input, [data-field-id="${CSS.escape(field)}"] select, [data-field-id="${CSS.escape(field)}"] textarea`,
  );
  node?.focus();
}

/** Binds one answer path and renders the right control for the field type. */
function BoundField({
  field,
  error,
  required,
  formId,
  formVersion,
  clientKey,
  labels,
}: {
  field: FormField;
  error?: string;
  /** Required *under the current answers* — `requiredIf` included — computed by the evaluator, not guessed here. */
  required: boolean;
  /** The pinned form, for the upload ticket (a file field cannot mint one without them). */
  formId: string;
  formVersion: number;
  clientKey: string;
  labels: FormBlockProps;
}) {
  const value = useStateValue<unknown>(`${FORM_STATE.answers}/${field.key}`);
  const { set } = useStateStore();
  const onChange = (next: unknown) => set(`${FORM_STATE.answers}/${field.key}`, next);
  const chrome = {
    id: field.key,
    label: labelOf(field),
    helper: field.helper,
    required,
    error,
  };
  const constraints = field.constraints ?? {};
  const options = field.options ?? [];

  switch (field.type) {
    case "longText":
      return (
        <LongTextControl
          chrome={chrome}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          placeholder={field.placeholder}
          rows={constraints.rows}
          maxLength={constraints.maxLength}
        />
      );
    case "email":
      return (
        <TextControl
          chrome={chrome}
          type="email"
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          placeholder={field.placeholder}
        />
      );
    case "number":
      return (
        <TextControl
          chrome={chrome}
          type="number"
          value={typeof value === "number" || typeof value === "string" ? value : ""}
          onChange={(next) => onChange(next === "" ? undefined : Number(next))}
          placeholder={field.placeholder}
          min={constraints.min}
          max={constraints.max}
        />
      );
    case "phone":
      return (
        <PhoneControl
          chrome={chrome}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          placeholder={field.placeholder}
        />
      );
    case "url":
      return (
        <UrlControl
          chrome={chrome}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          placeholder={field.placeholder ?? labels.formUrlPlaceholder}
        />
      );
    case "date":
      return (
        <DateControl
          chrome={chrome}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    case "select":
      return (
        <SelectControl
          chrome={chrome}
          options={options.map((option) => option.label)}
          optionValues={options.map((option) => option.value)}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          placeholder={field.placeholder ?? labels.formSelectPlaceholder}
        />
      );
    case "multiselect":
      return (
        <ChoiceGroupControl
          chrome={chrome}
          options={options.map((option) => option.label)}
          optionValues={options.map((option) => option.value)}
          multiple
          value={Array.isArray(value) ? (value as string[]) : []}
          onChange={(next) => onChange(next)}
        />
      );
    case "checkbox":
      return <CheckboxControl chrome={chrome} checked={value === true} onChange={onChange} />;
    case "rating":
      return (
        <RatingControl
          chrome={chrome}
          value={typeof value === "number" ? value : undefined}
          onChange={onChange}
          max={constraints.maxRating ?? 5}
        />
      );
    case "consent":
      return (
        <ConsentControl
          chrome={chrome}
          value={isConsentValue(value) ? value : null}
          onChange={onChange}
          version={field.consent?.version ?? ""}
          policyHref={field.consent?.policyHref}
        />
      );
    case "file":
      // The upload widget is a block of its own (it needs the ticket flow); bound here so the answer path stays
      // `/form/<key>` and the stored value is the `{assets:[{assetKey}]}` claim the server finalizes.
      return (
        <FieldFile
          props={{
            ...fileFieldProps(field, formId, formVersion),
            labels,
            clientKey,
            value: isFileAnswer(value) ? value : null,
          }}
          bindings={{ value: `${FORM_STATE.answers}/${field.key}` }}
          emit={() => {}}
        />
      );
    case "payment":
      // No input: the amount is the pinned price and the checkout is created by the server (§3.3).
      return <FieldPayment props={{ ...paymentFieldProps(field), labels }} emit={() => {}} />;
    default:
      return (
        <TextControl
          chrome={chrome}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          placeholder={field.placeholder}
        />
      );
  }
}

/** The stored/claimed file answer shape, without importing a second copy of the contract. */
function isFileAnswer(value: unknown): value is { assets: Array<{ assetKey: string }> } {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { assets?: unknown }).assets)
  );
}

function isConsentValue(value: unknown): value is ConsentValue {
  return typeof value === "object" && value !== null && "granted" in value;
}

/** Generic bound slot (used for the honeypot, which is not a form field). */
function BoundControl({
  path,
  children,
}: {
  path: string;
  children: (value: unknown, onChange: (next: unknown) => void) => React.ReactNode;
}) {
  const value = useStateValue<unknown>(path);
  const { set } = useStateStore();
  return <>{children(value, (next) => set(path, next))}</>;
}
