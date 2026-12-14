import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { cn } from "../../../lib/utils";

/**
 * Presentational field controls — no json-render dependency.
 *
 * They are used twice: by the catalog blocks (`field-blocks.tsx`, bound via `$bindState`) and by `FormBlock`
 * (bound directly to `/form/<key>` from the loaded definition). Keeping the control dumb means one implementation
 * per field type, whichever way the form was reached.
 */

export interface FieldChrome {
  id?: string;
  label: string;
  helper?: string | null;
  required?: boolean | null;
  error?: string | null;
}

export function FieldShell({
  chrome,
  children,
  className,
}: {
  chrome: FieldChrome;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)} data-field-id={chrome.id}>
      <Label htmlFor={chrome.id}>
        {chrome.label}
        {chrome.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {children}
      {chrome.helper && !chrome.error ? (
        <p id={`${chrome.id}-helper`} className="text-sm text-muted-foreground">
          {chrome.helper}
        </p>
      ) : null}
      {chrome.error ? (
        <p id={`${chrome.id}-error`} className="text-sm text-destructive" role="alert">
          {chrome.error}
        </p>
      ) : null}
    </div>
  );
}

export function PhoneControl({
  chrome,
  value,
  onChange,
  placeholder,
  autoComplete = "tel",
  onBlur,
}: {
  chrome: FieldChrome;
  value: string | null | undefined;
  onChange: (value: string) => void;
  placeholder?: string | null;
  autoComplete?: string;
  onBlur?: () => void;
}) {
  return (
    <FieldShell chrome={chrome}>
      <Input
        id={chrome.id}
        name={chrome.id}
        type="tel"
        inputMode="tel"
        autoComplete={autoComplete}
        placeholder={placeholder ?? ""}
        value={value ?? ""}
        aria-invalid={chrome.error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </FieldShell>
  );
}

export function UrlControl({
  chrome,
  value,
  onChange,
  placeholder,
  onBlur,
}: {
  chrome: FieldChrome;
  value: string | null | undefined;
  onChange: (value: string) => void;
  placeholder?: string | null;
  onBlur?: () => void;
}) {
  return (
    <FieldShell chrome={chrome}>
      <Input
        id={chrome.id}
        name={chrome.id}
        type="url"
        inputMode="url"
        autoComplete="url"
        placeholder={placeholder ?? ""}
        value={value ?? ""}
        aria-invalid={chrome.error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </FieldShell>
  );
}

export function DateControl({
  chrome,
  value,
  onChange,
  min,
  max,
  onBlur,
}: {
  chrome: FieldChrome;
  value: string | null | undefined;
  onChange: (value: string) => void;
  min?: string | null;
  max?: string | null;
  onBlur?: () => void;
}) {
  return (
    <FieldShell chrome={chrome}>
      <Input
        id={chrome.id}
        name={chrome.id}
        type="date"
        min={min ?? undefined}
        max={max ?? undefined}
        value={value ?? ""}
        aria-invalid={chrome.error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </FieldShell>
  );
}

export function RatingControl({
  chrome,
  value,
  onChange,
  max = 5,
}: {
  chrome: FieldChrome;
  value: number | null | undefined;
  onChange: (value: number) => void;
  max?: number;
}) {
  const buttons = Array.from({ length: max }, (_, index) => index + 1);
  return (
    <FieldShell chrome={chrome}>
      <fieldset>
        <legend className="sr-only">{chrome.label}</legend>
        <div className="flex flex-wrap gap-1.5">
          {buttons.map((rating) => {
            const selected = value === rating;
            return (
              <Button
                key={rating}
                type="button"
                size="sm"
                variant={selected ? "default" : "outline"}
                aria-pressed={selected}
                aria-label={`${chrome.label} ${rating}/${max}`}
                className="h-9 w-9 p-0"
                onClick={() => onChange(rating)}
              >
                {rating}
              </Button>
            );
          })}
        </div>
      </fieldset>
    </FieldShell>
  );
}

export interface ConsentValue {
  granted: boolean;
  version: string;
  at?: string;
}

export function ConsentControl({
  chrome,
  value,
  onChange,
  version,
  policyHref,
}: {
  chrome: FieldChrome;
  value: ConsentValue | null | undefined;
  onChange: (value: ConsentValue) => void;
  version: string;
  policyHref?: string | null;
}) {
  const granted = value?.granted === true;
  return (
    <div className={cn("space-y-2", chrome.error && "text-destructive")} data-field-id={chrome.id}>
      <div className="flex items-start gap-3">
        <input
          id={chrome.id}
          name={chrome.id}
          type="checkbox"
          className="mt-1 h-4 w-4 rounded border-input"
          checked={granted}
          aria-invalid={chrome.error ? true : undefined}
          onChange={(event) =>
            onChange({
              granted: event.target.checked,
              version,
              ...(event.target.checked ? { at: new Date().toISOString() } : {}),
            })
          }
        />
        <Label htmlFor={chrome.id} className="font-normal leading-relaxed">
          {chrome.label}
          {policyHref ? (
            <>
              {" "}
              <a className="underline" href={policyHref} target="_blank" rel="noreferrer">
                {policyHref}
              </a>
            </>
          ) : null}
        </Label>
      </div>
      {chrome.helper ? <p className="text-sm text-muted-foreground">{chrome.helper}</p> : null}
      {chrome.error ? (
        <p className="text-sm text-destructive" role="alert">
          {chrome.error}
        </p>
      ) : null}
    </div>
  );
}

export function ChoiceGroupControl({
  chrome,
  options,
  optionValues,
  multiple,
  value,
  onChange,
}: {
  chrome: FieldChrome;
  options: string[];
  optionValues?: string[] | null;
  multiple: boolean;
  value: string | string[] | null | undefined;
  onChange: (value: string | string[]) => void;
}) {
  const values = options.map(
    (_, index) => optionValues?.[index] ?? options[index] ?? String(index),
  );
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : []);
  return (
    <FieldShell chrome={chrome}>
      <fieldset className="space-y-2">
        <legend className="sr-only">{chrome.label}</legend>
        {options.map((label, index) => {
          const optionValue = values[index] ?? String(index);
          const checked = selected.has(optionValue);
          return (
            <label
              key={optionValue}
              className="flex items-center gap-2 text-sm"
              htmlFor={`${chrome.id}-${optionValue}`}
            >
              <input
                id={`${chrome.id}-${optionValue}`}
                type={multiple ? "checkbox" : "radio"}
                name={chrome.id}
                value={optionValue}
                checked={checked}
                onChange={(event) => {
                  if (!multiple) {
                    onChange(optionValue);
                    return;
                  }
                  const next = new Set(selected);
                  if (event.target.checked) next.add(optionValue);
                  else next.delete(optionValue);
                  onChange([...next]);
                }}
              />
              {label}
            </label>
          );
        })}
      </fieldset>
    </FieldShell>
  );
}

/**
 * Anti-spam field: rendered for humans only in the sense that it is invisible and skipped by assistive tech.
 * A bot that fills every input fills this one too.
 */
export function HoneypotControl({
  name,
  label,
  value,
  onChange,
}: {
  name: string;
  label: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type="text"
        tabIndex={-1}
        autoComplete="off"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function TextControl({
  chrome,
  type = "text",
  value,
  onChange,
  placeholder,
  autoComplete,
  min,
  max,
  step,
  onBlur,
}: {
  chrome: FieldChrome;
  type?: "text" | "email" | "number";
  value: string | number | null | undefined;
  onChange: (value: string) => void;
  placeholder?: string | null;
  autoComplete?: string;
  min?: number;
  max?: number;
  step?: number;
  onBlur?: () => void;
}) {
  const autoCompleteByType =
    type === "email" ? "email" : type === "number" ? "off" : (autoComplete ?? "on");
  return (
    <FieldShell chrome={chrome}>
      <Input
        id={chrome.id}
        name={chrome.id}
        type={type}
        inputMode={type === "number" ? "decimal" : undefined}
        autoComplete={autoCompleteByType}
        placeholder={placeholder ?? ""}
        min={min}
        max={max}
        step={step}
        value={value ?? ""}
        aria-invalid={chrome.error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </FieldShell>
  );
}

export function LongTextControl({
  chrome,
  value,
  onChange,
  placeholder,
  rows = 4,
  maxLength,
  onBlur,
}: {
  chrome: FieldChrome;
  value: string | null | undefined;
  onChange: (value: string) => void;
  placeholder?: string | null;
  rows?: number;
  maxLength?: number;
  onBlur?: () => void;
}) {
  return (
    <FieldShell chrome={chrome}>
      <textarea
        id={chrome.id}
        name={chrome.id}
        rows={rows}
        placeholder={placeholder ?? ""}
        maxLength={maxLength}
        value={value ?? ""}
        aria-invalid={chrome.error ? true : undefined}
        className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </FieldShell>
  );
}

export function SelectControl({
  chrome,
  options,
  optionValues,
  value,
  onChange,
  placeholder,
}: {
  chrome: FieldChrome;
  options: string[];
  optionValues?: string[] | null;
  value: string | null | undefined;
  onChange: (value: string) => void;
  placeholder?: string | null;
}) {
  return (
    <FieldShell chrome={chrome}>
      <select
        id={chrome.id}
        name={chrome.id}
        value={value ?? ""}
        aria-invalid={chrome.error ? true : undefined}
        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{placeholder ?? ""}</option>
        {options.map((label, index) => (
          <option key={optionValues?.[index] ?? label} value={optionValues?.[index] ?? label}>
            {label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function CheckboxControl({
  chrome,
  checked,
  onChange,
}: {
  chrome: FieldChrome;
  checked: boolean | null | undefined;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="space-y-2" data-field-id={chrome.id}>
      <div className="flex items-start gap-3">
        <input
          id={chrome.id}
          name={chrome.id}
          type="checkbox"
          className="mt-1 h-4 w-4 rounded border-input"
          checked={checked === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        <Label htmlFor={chrome.id} className="font-normal">
          {chrome.label}
          {chrome.required ? <span className="text-destructive"> *</span> : null}
        </Label>
      </div>
      {chrome.helper ? <p className="text-sm text-muted-foreground">{chrome.helper}</p> : null}
      {chrome.error ? (
        <p className="text-sm text-destructive" role="alert">
          {chrome.error}
        </p>
      ) : null}
    </div>
  );
}
