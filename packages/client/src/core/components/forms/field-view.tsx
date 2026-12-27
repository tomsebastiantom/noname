import { labelOf, type FormField } from "@noname/documents";
import {
  CheckboxControl,
  ChoiceGroupControl,
  ConsentControl,
  type ConsentValue,
  DateControl,
  FieldShell,
  LongTextControl,
  PhoneControl,
  RatingControl,
  SelectControl,
  TextControl,
  UrlControl,
} from "./field-controls";
import { FieldFile, type FieldFileLabels, fileFieldProps } from "./field-file";
import { FieldPayment, type FormPaymentLabels, paymentFieldProps } from "./field-payment";

/** Copy consumed by one rendered field. */
export type FormFieldViewLabels = {
  formUrlPlaceholder: string;
  formSelectPlaceholder: string;
};

/**
 * The one field-type switch shared by the published `FormBlock` and the admin draft preview.
 *
 * The binding differs (json-render `$state` for a visitor, local state for a draft preview); the
 * control per field type, the labels and the evaluator inputs do not.
 */
export function FormFieldView({
  field,
  value,
  onChange,
  error,
  required,
  formId,
  formVersion,
  clientKey,
  labels,
  paymentLabels,
  fileLabels,
  fileUnavailableMessage,
  bindingPath,
}: {
  field: FormField;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
  required: boolean;
  /** The pinned form, for the upload ticket (a file field cannot mint one without them). */
  formId: string;
  formVersion: number;
  clientKey: string;
  labels: FormFieldViewLabels;
  /** Required for a public form's settlement state/redirect copy; draft previews omit it. */
  paymentLabels?: FormPaymentLabels;
  /** Required when file uploads are offered; the draft preview disables uploads instead. */
  fileLabels?: FieldFileLabels;
  /** When set, a file field renders this explanation and never opens the upload flow. */
  fileUnavailableMessage?: string;
  /** json-render answer path for fields whose control binds state itself (file uploads). */
  bindingPath?: string;
}) {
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
      if (fileUnavailableMessage) {
        return (
          <FieldShell chrome={chrome}>
            <input
              id={chrome.id}
              name={chrome.id}
              type="file"
              disabled
              aria-describedby={`${chrome.id}-preview-note`}
              className="block w-full cursor-not-allowed rounded-md border border-input bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
            />
            <p id={`${chrome.id}-preview-note`} className="text-xs text-muted-foreground">
              {fileUnavailableMessage}
            </p>
          </FieldShell>
        );
      }
      if (!fileLabels) return null;
      return (
        <FieldFile
          props={{
            ...fileFieldProps(field, formId, formVersion),
            labels: fileLabels,
            clientKey,
            value: isFileAnswer(value) ? value : null,
          }}
          bindings={bindingPath ? { value: bindingPath } : undefined}
          emit={() => {}}
        />
      );
    case "payment":
      return (
        <FieldPayment
          props={{
            ...paymentFieldProps(field),
            ...(paymentLabels ? { labels: paymentLabels } : {}),
          }}
          emit={() => {}}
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
