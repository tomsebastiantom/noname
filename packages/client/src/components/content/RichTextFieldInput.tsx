import { lazy, Suspense } from "react";
import type { RichTextEditorLabels } from "../rich-text/RichTextTipTapEditor";
import type { MediaFieldLabels } from "./MediaFieldInput";

const RichTextTipTapEditor = lazy(() =>
  import("../rich-text/RichTextTipTapEditor").then((m) => ({
    default: m.RichTextTipTapEditor,
  })),
);

export function RichTextFieldInput({
  label,
  required,
  value,
  onChange,
  referenceTarget,
  mediaLabels,
  richTextLabels,
  requiredSuffix,
  constraints,
  contentDocumentId,
  collab,
  fieldKey,
  locale,
  onFocus,
}: Readonly<{
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  referenceTarget?: string;
  mediaLabels: MediaFieldLabels;
  richTextLabels: RichTextEditorLabels;
  requiredSuffix: string;
  constraints?: Record<string, unknown>;
  contentDocumentId?: string | null;
  /** Live collaboration is opt-in by the surface that renders the field — see shouldEnableCollab. */
  collab?: boolean;
  fieldKey?: string;
  locale?: string;
  onFocus?: () => void;
}>) {
  return (
    <Suspense
      fallback={
        <div className="min-h-40 rounded-md border border-input bg-muted/30" aria-busy="true" />
      }
    >
      <RichTextTipTapEditor
        label={label}
        required={required}
        value={value}
        onChange={onChange}
        referenceTarget={referenceTarget}
        mediaLabels={mediaLabels}
        labels={richTextLabels}
        requiredSuffix={requiredSuffix}
        constraints={constraints}
        contentDocumentId={contentDocumentId}
        collab={collab}
        fieldKey={fieldKey}
        locale={locale}
        onFocus={onFocus}
      />
    </Suspense>
  );
}
