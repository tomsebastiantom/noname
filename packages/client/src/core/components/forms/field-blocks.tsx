import { useBoundProp } from "@json-render/react";
import type { FormFieldCheck } from "@noname/documents";
import type { ComponentCtx } from "../types";
import {
  ChoiceGroupControl,
  ConsentControl,
  type ConsentValue,
  DateControl,
  HoneypotControl,
  PhoneControl,
  RatingControl,
  UrlControl,
} from "./field-controls";

/**
 * Catalog blocks for the field types `@json-render/shadcn` does not ship.
 *
 * Text, long text, email, number, select, single choice and boolean are rendered by the shadcn `Input`, `Textarea`,
 * `Select`, `Radio` and `Checkbox` blocks directly — these wrappers cover the rest. Every block binds with
 * `$bindState` on `value` and carries the same `checks` vocabulary, so the browser's validation is derived from the
 * same field definition the server enforces.
 */

type BaseFieldProps = {
  name: string;
  label: string;
  required?: boolean | null;
  helper?: string | null;
  checks?: FormFieldCheck[] | null;
};

function chrome(props: BaseFieldProps) {
  return {
    id: props.name,
    label: props.label,
    helper: props.helper ?? undefined,
    required: props.required ?? false,
  };
}

export function FieldPhone({
  props,
  bindings,
}: ComponentCtx<
  BaseFieldProps & {
    placeholder?: string | null;
    autocomplete?: string | null;
    value?: string | null;
  }
>) {
  const [value, setValue] = useBoundProp<string>(props.value ?? undefined, bindings?.value);
  return (
    <PhoneControl
      chrome={chrome(props)}
      value={value}
      onChange={setValue}
      placeholder={props.placeholder}
      autoComplete={props.autocomplete ?? "tel"}
    />
  );
}

export function FieldUrl({
  props,
  bindings,
}: ComponentCtx<BaseFieldProps & { placeholder?: string | null; value?: string | null }>) {
  const [value, setValue] = useBoundProp<string>(props.value ?? undefined, bindings?.value);
  return (
    <UrlControl
      chrome={chrome(props)}
      value={value}
      onChange={setValue}
      placeholder={props.placeholder}
    />
  );
}

export function FieldDate({
  props,
  bindings,
}: ComponentCtx<
  BaseFieldProps & { min?: string | null; max?: string | null; value?: string | null }
>) {
  const [value, setValue] = useBoundProp<string>(props.value ?? undefined, bindings?.value);
  return (
    <DateControl
      chrome={chrome(props)}
      value={value}
      onChange={setValue}
      min={props.min}
      max={props.max}
    />
  );
}

export function FieldRating({
  props,
  bindings,
}: ComponentCtx<BaseFieldProps & { max: number; value?: number | null }>) {
  const [value, setValue] = useBoundProp<number>(props.value ?? undefined, bindings?.value);
  return <RatingControl chrome={chrome(props)} value={value} onChange={setValue} max={props.max} />;
}

export function FieldConsent({
  props,
  bindings,
}: ComponentCtx<
  BaseFieldProps & {
    consentVersion: string;
    consentPurpose: string;
    policyHref?: string | null;
    value?: ConsentValue | null;
  }
>) {
  const [value, setValue] = useBoundProp<ConsentValue>(props.value ?? undefined, bindings?.value);
  return (
    <ConsentControl
      chrome={chrome(props)}
      value={value}
      onChange={setValue}
      version={props.consentVersion}
      policyHref={props.policyHref}
    />
  );
}

export function FieldChoiceGroup({
  props,
  bindings,
}: ComponentCtx<
  BaseFieldProps & {
    options: string[];
    optionValues?: string[] | null;
    multiple: boolean;
    value?: string | string[] | null;
  }
>) {
  const [value, setValue] = useBoundProp<string | string[]>(
    props.value ?? undefined,
    bindings?.value,
  );
  return (
    <ChoiceGroupControl
      chrome={chrome(props)}
      options={props.options}
      optionValues={props.optionValues}
      multiple={props.multiple}
      value={value}
      onChange={setValue}
    />
  );
}

export function FieldHoneypot({
  props,
  bindings,
}: ComponentCtx<{ name: string; label: string; value?: string | null }>) {
  const [value, setValue] = useBoundProp<string>(props.value ?? undefined, bindings?.value);
  return (
    <HoneypotControl name={props.name} label={props.label} value={value} onChange={setValue} />
  );
}
