import type { ReferenceFieldOptions } from "../../core/actions/content";
import type { ContentFieldSchema } from "../../documents/content-entries";
import type { RichTextEditorLabels } from "../rich-text/RichTextTipTapEditor";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { EmailSpecFieldInput, type EmailSpecFieldLabels } from "./EmailSpecFieldInput";
import { MediaFieldInput, type MediaFieldLabels } from "./MediaFieldInput";
import { ReferenceFieldInput, type ReferenceFieldLabels } from "./ReferenceFieldInput";
import { RichTextFieldInput } from "./RichTextFieldInput";

export type ContentFieldLabels = EmailSpecFieldLabels & {
  fieldLocalizedSuffix: string;
  fieldChooseOptionLabel: string;
  fieldEmptyOptionLabel: string;
  fieldJsonArrayPlaceholder: string;
  fieldMediaListPlaceholder: string;
  fieldJsonListHint: string;
};

export function ContentEntryFieldInput({
  field,
  value,
  onChange,
  locale,
  contentType,
  mediaLabels,
  referenceLabels,
  contentFieldLabels,
  richTextLabels,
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
  referenceLabels: ReferenceFieldLabels;
  contentFieldLabels: ContentFieldLabels;
  richTextLabels: RichTextEditorLabels;
  referenceOptions?: Record<string, ReferenceFieldOptions>;
  contentDocumentId?: string | null;
  /** Live collaboration is opt-in by the surface that renders the field — see shouldEnableCollab. */
  collab?: boolean;
  onFieldFocus?: () => void;
}) {
  if (contentType === "notification_email" && field.key === "spec") {
    return (
      <EmailSpecFieldInput
        field={field}
        value={value}
        onChange={onChange}
        labels={contentFieldLabels}
      />
    );
  }

  if (field.type === "json") {
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? contentFieldLabels.fieldRequiredSuffix : ""}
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
        requiredSuffix={contentFieldLabels.fieldRequiredSuffix}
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
        requiredSuffix={contentFieldLabels.fieldRequiredSuffix}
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
          {field.required ? contentFieldLabels.fieldRequiredSuffix : ""}
          {field.isLocalizable ? contentFieldLabels.fieldLocalizedSuffix : ""}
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
        label={`${field.label}${field.isLocalizable ? contentFieldLabels.fieldLocalizedSuffix : ""}`}
        required={field.required}
        value={value}
        onChange={onChange}
        referenceTarget={field.references}
        mediaLabels={mediaLabels}
        richTextLabels={richTextLabels}
        requiredSuffix={contentFieldLabels.fieldRequiredSuffix}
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
          {field.required ? contentFieldLabels.fieldRequiredSuffix : ""}
        </Label>
        <select
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          required={field.required}
          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
        >
          <option value="">
            {field.required
              ? contentFieldLabels.fieldChooseOptionLabel
              : contentFieldLabels.fieldEmptyOptionLabel}
          </option>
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
          {field.required ? contentFieldLabels.fieldRequiredSuffix : ""}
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
          {field.required ? contentFieldLabels.fieldRequiredSuffix : ""}
        </Label>
        <textarea
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFieldFocus}
          rows={4}
          required={field.required}
          spellCheck={false}
          placeholder={
            field.type === "mediaList"
              ? contentFieldLabels.fieldMediaListPlaceholder
              : contentFieldLabels.fieldJsonArrayPlaceholder
          }
          className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
        />
        <p className="text-xs text-muted-foreground">{contentFieldLabels.fieldJsonListHint}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={field.key}>
        {field.label}
        {field.required ? contentFieldLabels.fieldRequiredSuffix : ""}
        {field.isLocalizable ? contentFieldLabels.fieldLocalizedSuffix : ""}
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
