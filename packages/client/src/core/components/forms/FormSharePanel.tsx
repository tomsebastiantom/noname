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
}

export function FormSharePanel({
  distribution,
  qrSvg,
  loading,
  error,
  title,
}: Readonly<FormSharePanelProps>) {
  if (loading) return <p className="text-sm text-muted-foreground">…</p>;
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
    return (
      <p className="text-sm text-muted-foreground">
        Publish the form to get a share link — a draft has no public revision to point at.
      </p>
    );
  }

  return (
    <div className="space-y-4" data-form-share={distribution.slug}>
      <div>
        <h2 className="text-sm font-semibold">{title ?? "Share this form"}</h2>
        <p className="text-xs text-muted-foreground">
          {distribution.slug} · published revision {distribution.revision}. Every link below opens
          the same published version.
        </p>
      </div>

      <dl className="space-y-3">
        <ShareRow label="Share link" value={distribution.canonical.url} />
        <ShareRow label="Embed (iframe)" value={distribution.embed.url} />
        <ShareRow label="Popup" value={distribution.popup.url} />
      </dl>

      {qrSvg ? (
        <figure className="flex flex-wrap items-center gap-3">
          <img
            alt={`QR code for /f/${distribution.slug}`}
            className="h-32 w-32 rounded border border-border bg-white"
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
          />
          <figcaption className="text-xs text-muted-foreground">
            Scan to open the canonical URL. The code encodes the published link, so reprint it after
            a slug change.
          </figcaption>
        </figure>
      ) : null}

      <div className="space-y-2">
        <p className="text-xs font-medium">Paste this where the form should appear</p>
        <Snippet label="Embed script" value={distribution.embedScript} />
        <Snippet label="Inline embed" value={distribution.iframeSnippet} />
        <Snippet label="Popup trigger" value={distribution.popupSnippet} />
        <p className="text-xs text-muted-foreground">
          The embed runs inside your page as an iframe. A success redirect is posted to the host
          page (<code>noname.form.redirect</code>) so the visitor stays on your site; a payment
          opens in a tab, because checkout pages refuse to be framed. The embed script is the same
          iframe plus its listener in one line — add <code>data-target="#slot"</code> to place it in
          an element, or <code>data-trigger="popup"</code> to bind the global popup instead.
        </p>
      </div>
    </div>
  );
}

function ShareRow({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="space-y-1">
      <dt className="text-xs font-medium">{label}</dt>
      <dd className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{value}</code>
        <CopyButton value={value} />
      </dd>
    </div>
  );
}

function Snippet({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        <CopyButton value={value} />
      </div>
      <pre className="overflow-x-auto rounded bg-muted px-2 py-1 text-xs">
        <code>{value}</code>
      </pre>
    </div>
  );
}

function CopyButton({ value }: Readonly<{ value: string }>) {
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
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}
