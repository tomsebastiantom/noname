import type { Spec } from "@json-render/core";
import { JSONUIProvider, Renderer } from "@json-render/react-email";
import { useMemo } from "react";
import { renderToStaticMarkup } from "react-dom/server.browser";
import { Label } from "../ui/label";

export type EmailSpecFieldLabels = {
  fieldRequiredSuffix: string;
  emailSpecHint: string;
  emailSpecPreviewHeading: string;
  emailSpecPreviewTitle: string;
  emailSpecInvalidMessage: string;
  emailSpecPreviewName: string;
  emailSpecPreviewStoreName: string;
  emailSpecPreviewTaskName: string;
  emailSpecPreviewSummary: string;
};

function parseSpecJson(raw: string): Spec | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.root !== "string" || typeof record.elements !== "object") return null;
    return parsed as Spec;
  } catch {
    return null;
  }
}

export function EmailSpecFieldInput({
  field,
  value,
  onChange,
  labels,
}: {
  field: { key: string; label: string; required: boolean };
  value: string;
  onChange: (value: string) => void;
  labels: EmailSpecFieldLabels;
}) {
  const spec = parseSpecJson(value);
  const previewHtml = useMemo(() => {
    if (!spec) return "";
    // An email spec is a whole document (<html><head>…). Rendering it as markup and letting the browser parse
    // it inside an iframe is the only shape that does not nest <html> in the page or in another <body>.
    try {
      return renderToStaticMarkup(
        <JSONUIProvider
          initialState={{
            name: labels.emailSpecPreviewName,
            storeName: labels.emailSpecPreviewStoreName,
            taskName: labels.emailSpecPreviewTaskName,
            summary: labels.emailSpecPreviewSummary,
          }}
        >
          <Renderer spec={spec} loading={false} />
        </JSONUIProvider>,
      );
    } catch {
      return "";
    }
  }, [spec, labels]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={field.key}>
          {field.label}
          {field.required ? labels.fieldRequiredSuffix : ""}
        </Label>
        <textarea
          id={field.key}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={12}
          required={field.required}
          spellCheck={false}
          className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
        />
        <p className="text-xs text-muted-foreground">{labels.emailSpecHint}</p>
      </div>

      {spec ? (
        <div className="rounded-md border border-input bg-muted/30 p-3">
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            {labels.emailSpecPreviewHeading}
          </p>
          <iframe
            title={labels.emailSpecPreviewTitle}
            sandbox=""
            srcDoc={previewHtml}
            className="h-[420px] w-full rounded border bg-white text-sm"
          />
        </div>
      ) : value.trim() ? (
        <p className="text-xs text-destructive">{labels.emailSpecInvalidMessage}</p>
      ) : null}
    </div>
  );
}
