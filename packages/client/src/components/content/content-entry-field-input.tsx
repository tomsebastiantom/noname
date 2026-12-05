import type { ReferenceFieldOptions } from "../../core/actions/content";
import type { ContentFieldSchema } from "../../documents/content-entries";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { EmailSpecFieldInput } from "./EmailSpecFieldInput";
import { MediaFieldInput, type MediaFieldLabels } from "./MediaFieldInput";
import { ReferenceFieldInput, type ReferenceFieldLabels } from "./ReferenceFieldInput";
import { RichTextFieldInput } from "./RichTextFieldInput";

const defaultReferenceLabels: ReferenceFieldLabels = {
  entriesLoadingLabel: "Loading entries…",
  emptyLabel: "No {type} entries yet.",
  selectedPrefix: "Selected:",
  clearLabel: "Clear",
  missingTargetMessage:
    'Reference field "{label}" is missing schema references (target content type).',
};

export function ContentEntryFieldInput({
  field,
  value,
  onChange,
  locale,
  contentType,
  mediaLabels,
  referenceLabels = defaultReferenceLabels,
  referenceOptions,
  contentDocumentId,
  collab,
  onFieldFocus,
}: {
  field: ContentFieldSchema;
  value: string;
  onChange: (value: string) => void;
  locale: string;
  contentType?: string;
  mediaLabels: MediaFieldLabels;
  referenceLabels?: ReferenceFieldLabels;
  referenceOptions?: Record<string, ReferenceFieldOptions>;
  contentDocumentId?: string | null;
  /** Live collaboration is opt-in by the surface that renders the field — see shouldEnableCollab. */
  collab?: boolean;
  onFieldFocus?: () => void;
}) {
  if (contentType === "notification_email" && field.key === "spec") {
    return <EmailSpecFieldInput field={field} value={value} onChange={onChange} />;
  }

  if (field.type === "json") {
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? " *" : ""}
        </Label>
        <textarea
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          rows={8}
          required={field.required}
          spellCheck={false}
          className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
        />
      </div>
    );
  }
  if (field.type === "boolean") {
    return (
      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={value === "true"}
          onChange={(e) => onChange(e.target.checked ? "true" : "false")}
          className="size-4 rounded border-input"
        />
        <span className="text-sm">{field.label}</span>
      </label>
    );
  }

  if (field.type === "media") {
    return (
      <MediaFieldInput
        label={field.label}
        required={field.required}
        value={value}
        onChange={onChange}
        labels={mediaLabels}
      />
    );
  }

  if (field.type === "reference") {
    const targetContentType = field.references ?? "";
    return (
      <ReferenceFieldInput
        label={field.label}
        required={field.required}
        targetContentType={targetContentType}
        locale={locale}
        value={value}
        onChange={onChange}
        labels={referenceLabels}
        referenceOptions={targetContentType ? referenceOptions?.[targetContentType] : undefined}
      />
    );
  }

  if (field.type === "longText") {
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? " *" : ""}
          {field.isLocalizable ? " (localized)" : ""}
        </Label>
        <textarea
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          rows={5}
          required={field.required}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        />
      </div>
    );
  }

  if (field.type === "richText") {
    return (
      <RichTextFieldInput
        label={`${field.label}${field.isLocalizable ? " (localized)" : ""}`}
        required={field.required}
        value={value}
        onChange={onChange}
        referenceTarget={field.references}
        mediaLabels={mediaLabels}
        constraints={field.constraints}
        contentDocumentId={contentDocumentId}
        collab={collab}
        fieldKey={field.key}
        locale={locale}
        onFocus={onFieldFocus}
      />
    );
  }

  if (field.type === "enum") {
    const options = field.options ?? [];
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? " *" : ""}
        </Label>
        <select
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          required={field.required}
          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
        >
          <option value="">{field.required ? "Choose…" : "—"}</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (field.type === "date") {
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? " *" : ""}
        </Label>
        <Input
          id={field.key}
          type="date"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          required={field.required}
        />
      </div>
    );
  }

  if (field.type === "array" || field.type === "mediaList") {
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? " *" : ""}
        </Label>
        <textarea
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          rows={4}
          required={field.required}
          spellCheck={false}
          placeholder={field.type === "mediaList" ? '["asset-id", …]' : "[…]"}
          className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
        />
        <p className="text-xs text-muted-foreground">JSON list; a richer editor is still due.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={field.key}>
        {field.label}
        {field.required ? " *" : ""}
        {field.isLocalizable ? " (localized)" : ""}
      </Label>
      <Input
        id={field.key}
        type={field.type === "number" ? "number" : "text"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFieldFocus}
        required={field.required}
      />
    </div>
  );
}
