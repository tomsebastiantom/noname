import type { FormDistributionDto } from "@noname/contracts";
import { useState } from "react";
import { Button } from "../../../components/ui/button";

/**
 * The share surface for a published form (RFC-FORM-003 §5.1): the canonical link, the iframe entry, the popup entry
 * and the QR — the same form, four ways in.
 *
 * Everything it renders is composed **server-side** by the distribution route. That is deliberate: the snippets are
 * the part a copy-paste mistake breaks (a missing `referrerpolicy`, an iframe with no `title`), and the admin is the
 * wrong place to keep a second template. This component only decides what to show in which order.
 *
 * It is presentational (no fetch, no state store) so it can be rendered to static markup in the node test environment
 * and mounted by `FormsAdmin` — the catalogue registration is the integrator's line, not this file's job.
 */

export interface FormSharePanelProps {
  distribution: FormDistributionDto | null;
  /** The QR as an SVG document (the route answers `image/svg+xml`, so the action fetches text). */
  qrSvg?: string | null;
  loading?: boolean;
  error?: string | null;
  title?: string;
  /** Flat props from the form-builder layout document. */
  labels: FormSharePanelLabels;
}

export type FormSharePanelLabels = {
  formShareTitleFallback: string;
  formShareLoadingLabel: string;
  formShareDraftMessage: string;
  formShareMetaTemplate: string;
  formShareLinkLabel: string;
  formShareEmbedLabel: string;
  formSharePopupLabel: string;
  formShareQrAltTemplate: string;
  formShareQrCaption: string;
  formSharePasteHint: string;
  formShareEmbedScriptLabel: string;
  formShareInlineEmbedLabel: string;
  formSharePopupTriggerLabel: string;
  formShareEmbedNotePrefix: string;
  formShareEmbedNoteMiddle: string;
  formShareEmbedNoteMiddle2: string;
  formShareEmbedNoteSuffix: string;
  formShareCopyLabel: string;
  formShareCopiedLabel: string;
};

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

export function FormSharePanel({
  distribution,
  qrSvg,
  loading,
  error,
  title,
  labels,
}: Readonly<FormSharePanelProps>) {
  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.formShareLoadingLabel}</p>;
  }
  if (error) {
    return (
      <p
        className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
        role="alert"
      >
        {error}
      </p>
    );
  }
  if (!distribution) {
    return <p className="text-sm text-muted-foreground">{labels.formShareDraftMessage}</p>;
  }

  return (
    <div className="space-y-4" data-form-share={distribution.slug}>
      <div>
        <h2 className="text-sm font-semibold">{title ?? labels.formShareTitleFallback}</h2>
        <p className="text-xs text-muted-foreground">
          {fillTemplate(labels.formShareMetaTemplate, {
            slug: distribution.slug,
            revision: distribution.revision,
          })}
        </p>
      </div>

      <dl className="space-y-3">
        <ShareRow
          label={labels.formShareLinkLabel}
          value={distribution.canonical.url}
          copyLabel={labels.formShareCopyLabel}
          copiedLabel={labels.formShareCopiedLabel}
        />
        <ShareRow
          label={labels.formShareEmbedLabel}
          value={distribution.embed.url}
          copyLabel={labels.formShareCopyLabel}
          copiedLabel={labels.formShareCopiedLabel}
        />
        <ShareRow
          label={labels.formSharePopupLabel}
          value={distribution.popup.url}
          copyLabel={labels.formShareCopyLabel}
          copiedLabel={labels.formShareCopiedLabel}
        />
      </dl>

      {qrSvg ? (
        <figure className="flex flex-wrap items-center gap-3">
          <img
            alt={fillTemplate(labels.formShareQrAltTemplate, { slug: distribution.slug })}
            className="h-32 w-32 rounded border border-border bg-white"
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
          />
          <figcaption className="text-xs text-muted-foreground">
            {labels.formShareQrCaption}
          </figcaption>
        </figure>
      ) : null}

      <div className="space-y-2">
        <p className="text-xs font-medium">{labels.formSharePasteHint}</p>
        <Snippet
          label={labels.formShareEmbedScriptLabel}
          value={distribution.embedScript}
          copyLabel={labels.formShareCopyLabel}
          copiedLabel={labels.formShareCopiedLabel}
        />
        <Snippet
          label={labels.formShareInlineEmbedLabel}
          value={distribution.iframeSnippet}
          copyLabel={labels.formShareCopyLabel}
          copiedLabel={labels.formShareCopiedLabel}
        />
        <Snippet
          label={labels.formSharePopupTriggerLabel}
          value={distribution.popupSnippet}
          copyLabel={labels.formShareCopyLabel}
          copiedLabel={labels.formShareCopiedLabel}
        />
        <p className="text-xs text-muted-foreground">
          {labels.formShareEmbedNotePrefix}
          <code>noname.form.redirect</code>
          {labels.formShareEmbedNoteMiddle}
          <code>data-target="#slot"</code>
          {labels.formShareEmbedNoteMiddle2}
          <code>data-trigger="popup"</code>
          {labels.formShareEmbedNoteSuffix}
        </p>
      </div>
    </div>
  );
}

function ShareRow({
  label,
  value,
  copyLabel,
  copiedLabel,
}: Readonly<{ label: string; value: string; copyLabel: string; copiedLabel: string }>) {
  return (
    <div className="space-y-1">
      <dt className="text-xs font-medium">{label}</dt>
      <dd className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{value}</code>
        <CopyButton value={value} copyLabel={copyLabel} copiedLabel={copiedLabel} />
      </dd>
    </div>
  );
}

function Snippet({
  label,
  value,
  copyLabel,
  copiedLabel,
}: Readonly<{ label: string; value: string; copyLabel: string; copiedLabel: string }>) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        <CopyButton value={value} copyLabel={copyLabel} copiedLabel={copiedLabel} />
      </div>
      <pre className="overflow-x-auto rounded bg-muted px-2 py-1 text-xs">
        <code>{value}</code>
      </pre>
    </div>
  );
}

function CopyButton({
  value,
  copyLabel,
  copiedLabel,
}: Readonly<{ value: string; copyLabel: string; copiedLabel: string }>) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        // A clipboard refusal (insecure context, denied permission) must not look like a copy.
        void navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
    >
      {copied ? copiedLabel : copyLabel}
    </Button>
  );
}
