import { useActions, useStateStore, useStateValue } from "@json-render/react";
import {
  type FormField,
  type FormFieldError,
  labelOf,
  validateFormSubmission,
} from "@noname/documents";
import { useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  FORM_CONTROL_KEYS,
  FORM_STATE,
  type FormRenderState,
  type FormSubmitState,
} from "../forms-state";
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
  honeypotName?: string | null;
}

/**
 * The form session: loads a published form by slug, renders its fields, validates with the *same* validator the
 * server runs, and submits through the `submitForm` catalog action.
 *
 * The definition is the source of truth for what is rendered — the block does not ask the page editor to compose
 * thirteen field blocks. Field labels/options/required all come from the pinned form definition.
 */
export function FormBlock({ props }: ComponentCtx<FormBlockProps>) {
  const render = useStateValue<FormRenderState>(FORM_STATE.render);
  const submit = useStateValue<FormSubmitState>(FORM_STATE.status);
  const answers = useStateValue<Record<string, unknown>>(FORM_STATE.answers) ?? {};
  const { execute } = useActions();
  const { set } = useStateStore();
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const mountedAt = useRef(Date.now());
  const clientKey = useRef<string>(createClientKey());

  const slug = useMemo(() => {
    if (props.formSlug) return props.formSlug;
    if (!props.slugFromPath || typeof window === "undefined") return "";
    const segments = window.location.pathname.split("/").filter(Boolean);
    return segments[segments.length - 1] ?? "";
  }, [props.formSlug, props.slugFromPath]);

  useMountAction(
    "loadPublicForm",
    useMemo(() => ({ slug }), [slug]),
  );

  const definition = render?.definition;
  const honeypotName = props.honeypotName ?? "__hp";

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!definition || !render?.formId || !render.version) return;

    const data: Record<string, unknown> = {};
    for (const field of definition.fields) {
      const value = answers[field.key];
      if (value !== undefined && value !== null && value !== "") data[field.key] = value;
    }

    // The same validator the server runs: identical rules, identical messages, no drift.
    const check = validateFormSubmission(definition, data);
    if (!check.valid) {
      setErrors(toErrorMap(check.errors));
      set(FORM_STATE.status, {
        status: "error",
        message: props.errorMessage,
        fieldErrors: check.errors,
      } satisfies FormSubmitState);
      focusFirstError(check.errors);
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

  if (render?.status === "error") {
    return (
      <p className="text-sm text-muted-foreground">{render.message ?? props.unavailableMessage}</p>
    );
  }
  if (render?.status === "closed") {
    return <p className="text-sm text-muted-foreground">{render.message ?? props.closedMessage}</p>;
  }
  if (!definition) {
    return <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>;
  }

  if (submit?.status === "success") {
    const message = definition.settings?.successMessage ?? props.successMessage;
    return (
      <div className="rounded-md border border-border p-6" role="status">
        <p className="text-sm">{message}</p>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => void onSubmit(event)}
      noValidate
      data-form-slug={slug}
    >
      {definition.title ? <h2 className="text-lg font-semibold">{definition.title}</h2> : null}
      {definition.description ? (
        <p className="text-sm text-muted-foreground">{definition.description}</p>
      ) : null}

      {definition.fields.map((field) => (
        <BoundField key={field.key} field={field} error={errors[field.key]} />
      ))}

      <BoundControl path={`${FORM_STATE.answers}/${FORM_CONTROL_KEYS.honeypot}`}>
        {(value, onChange) => (
          <HoneypotControl
            name={honeypotName}
            value={typeof value === "string" ? value : ""}
            onChange={onChange}
          />
        )}
      </BoundControl>

      <Button type="submit" disabled={pending}>
        {pending ? props.submittingLabel : props.submitLabel}
      </Button>

      {submit?.status === "error" ? (
        <p className="text-sm text-destructive" role="alert">
          {submit.message ?? props.errorMessage}
        </p>
      ) : null}
    </form>
  );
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

function focusFirstError(errors: FormFieldError[]): void {
  const first = errors.find((error) => error.field);
  if (!first || typeof document === "undefined") return;
  const node = document.querySelector<HTMLElement>(
    `[data-field-id="${CSS.escape(first.field)}"] input, [data-field-id="${CSS.escape(first.field)}"] select, [data-field-id="${CSS.escape(first.field)}"] textarea`,
  );
  node?.focus();
}

/** Binds one answer path and renders the right control for the field type. */
function BoundField({ field, error }: { field: FormField; error?: string }) {
  const value = useStateValue<unknown>(`${FORM_STATE.answers}/${field.key}`);
  const { set } = useStateStore();
  const onChange = (next: unknown) => set(`${FORM_STATE.answers}/${field.key}`, next);
  const chrome = {
    id: field.key,
    label: labelOf(field),
    helper: field.helper,
    required: field.required ?? field.type === "consent",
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
          placeholder={field.placeholder}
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
          placeholder={field.placeholder}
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
