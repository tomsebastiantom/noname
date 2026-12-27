import { siteDomainLabels as defaultSiteDomainLabels } from "@noname/layout-defaults";
import { type FormEvent, useEffect, useId, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { ComponentCtx } from "../../../core/components/types";
import { formatApiError } from "../../../lib/api";
import {
  loadSiteDomain,
  loadTenantSiteDomain,
  renameMayHaveCommitted,
  saveSiteDomain,
  saveTenantSiteDomain,
} from "./site-domain-client";

/**
 * The site's domain/slug editor (G1).
 *
 * One component for both wirings, because the *thing being edited* is one field and the difference is
 * only compass: without `orgId` it edits the signed-in tenant's own site through
 * `/api/tenants/domain`; with `orgId` it is the platform operator's override through
 * `/api/platform/tenants/:orgId/domain`. The server decides whether the second is allowed.
 *
 * Validation is the server's: the reserved vocabulary and the uniqueness claim live in one place
 * (`domains/tenant/site-domain.ts`), so this panel does not keep a second copy that can drift. What it
 * does do is refuse to send an empty value and show the server's own message for a 400/409/403.
 */
type SiteDomainLabels = {
  title: string;
  description: string | null;
  /** Set only by the platform wiring: the tenant whose site this panel edits. */
  orgId?: string | null;
  slugLabel: string;
  slugPlaceholder: string;
  hint: string;
  saveLabel: string;
  savingLabel: string;
  loadingLabel: string;
  successMessage: string;
  /** Shown after a 503: the rename may have committed even though the save reported failure. */
  renameMayHaveLanded: string;
  // Optional so a panel published before the rename confirmation existed still renders with the
  // shipped copy instead of blank labels.
  confirmTitle?: string;
  currentAddressLabel?: string;
  newAddressLabel?: string;
  noCurrentAddressLabel?: string;
  oldAddressStopsServingLabel?: string;
  claimAddressNoteLabel?: string;
  confirmRenameLabel?: string;
  confirmClaimLabel?: string;
  confirmDismissLabel?: string;
};

type SiteDomainFormProps = ComponentCtx<SiteDomainLabels>;

type PanelState =
  { status: "loading" } | { status: "ready"; slug: string } | { status: "failed"; error: string };

function siteAddressUrl(
  slug: string,
  location: Pick<Location, "protocol" | "hostname" | "port"> | undefined,
): string {
  const address = slug.trim();
  if (!address) return "";
  const hostname = location?.hostname?.trim() ?? "";
  if (!hostname) return address;
  const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.includes(":");
  const labels = hostname.split(".");
  const base =
    hostname === "localhost"
      ? "localhost"
      : isIp || labels.length < 2
        ? ""
        : labels.slice(1).join(".");
  if (!base) return address;
  const port = location?.port ? `:${location.port}` : "";
  return `${location?.protocol ?? "https:"}//${address}.${base}${port}`;
}

export function SiteDomainForm({ props }: SiteDomainFormProps) {
  const labels = props;
  const targetOrgId = labels.orgId?.trim() || null;
  const [panel, setPanel] = useState<PanelState>({ status: "loading" });
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pendingSlug, setPendingSlug] = useState<string | null>(null);
  const headingId = useId();
  const copy = {
    confirmTitle: labels.confirmTitle ?? defaultSiteDomainLabels.confirmTitle,
    currentAddressLabel: labels.currentAddressLabel ?? defaultSiteDomainLabels.currentAddressLabel,
    newAddressLabel: labels.newAddressLabel ?? defaultSiteDomainLabels.newAddressLabel,
    noCurrentAddressLabel:
      labels.noCurrentAddressLabel ?? defaultSiteDomainLabels.noCurrentAddressLabel,
    oldAddressStopsServingLabel:
      labels.oldAddressStopsServingLabel ?? defaultSiteDomainLabels.oldAddressStopsServingLabel,
    claimAddressNoteLabel:
      labels.claimAddressNoteLabel ?? defaultSiteDomainLabels.claimAddressNoteLabel,
    confirmRenameLabel: labels.confirmRenameLabel ?? defaultSiteDomainLabels.confirmRenameLabel,
    confirmClaimLabel: labels.confirmClaimLabel ?? defaultSiteDomainLabels.confirmClaimLabel,
    confirmDismissLabel: labels.confirmDismissLabel ?? defaultSiteDomainLabels.confirmDismissLabel,
  };

  useEffect(() => {
    let cancelled = false;
    const load = targetOrgId ? loadTenantSiteDomain(targetOrgId) : loadSiteDomain();
    load
      .then((domain) => {
        if (cancelled) return;
        const slug = domain.slug ?? "";
        setPanel({ status: "ready", slug });
        setDraft(slug);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setPanel({ status: "failed", error: formatApiError(cause) });
      });
    return () => {
      cancelled = true;
    };
  }, [targetOrgId]);

  async function commitSave(slug: string) {
    setSaving(true);
    setPendingSlug(null);
    setError(null);
    setSuccess(null);
    try {
      const saved = targetOrgId
        ? await saveTenantSiteDomain(targetOrgId, slug)
        : await saveSiteDomain(slug);
      const next = saved.slug ?? slug;
      setPanel({ status: "ready", slug: next });
      setDraft(next);
      setSuccess(labels.successMessage);
    } catch (cause) {
      // A post-commit 503 still changed the slug. Re-read it so the panel shows the truth instead of
      // leaving the operator looking at the old value (and re-submitting it as a "repair").
      if (renameMayHaveCommitted(cause)) {
        try {
          const latest = targetOrgId
            ? await loadTenantSiteDomain(targetOrgId)
            : await loadSiteDomain();
          const next = latest.slug ?? "";
          setPanel({ status: "ready", slug: next });
          setDraft(next);
        } catch {
          // Keep the local draft; the error below is the message that matters.
        }
      }
      setError(
        renameMayHaveCommitted(cause)
          ? `${formatApiError(cause)} ${labels.renameMayHaveLanded}`
          : formatApiError(cause),
      );
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || pendingSlug !== null) return;
    const slug = draft.trim();
    setError(null);
    setSuccess(null);
    if (!slug) {
      // The server would answer 400 for this; not round-tripping an empty claim is the one rule worth
      // keeping here because it is not a vocabulary decision.
      setError(`${labels.slugLabel} — ${labels.hint}`);
      return;
    }
    const currentSlug = panel.status === "ready" ? panel.slug : "";
    if (slug !== currentSlug) {
      // A rename needs an explicit look at what stops serving. The confirmation panel owns the
      // next click; saving an unchanged address stays the direct repair path.
      setPendingSlug(slug);
      return;
    }
    void commitSave(slug);
  }

  if (panel.status === "loading") {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (panel.status === "failed") {
    return (
      <Alert variant="destructive">
        <AlertDescription>{panel.error}</AlertDescription>
      </Alert>
    );
  }

  const currentSlug = panel.slug;
  const currentUrl = currentSlug ? siteAddressUrl(currentSlug, globalThis.location) : "";
  const nextUrl = pendingSlug ? siteAddressUrl(pendingSlug, globalThis.location) : "";

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description && <CardDescription>{labels.description}</CardDescription>}
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="site-domain-slug">{labels.slugLabel}</Label>
            <Input
              id="site-domain-slug"
              value={draft}
              placeholder={labels.slugPlaceholder}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
                setSuccess(null);
                setPendingSlug(null);
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-xs text-muted-foreground">{labels.hint}</p>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {success && (
            <Alert>
              <AlertDescription>{success}</AlertDescription>
            </Alert>
          )}

          {pendingSlug !== null ? (
            <section
              aria-labelledby={headingId}
              className="rounded-md border border-border bg-muted/20 p-3"
            >
              <h2 id={headingId} className="text-sm font-medium">
                {copy.confirmTitle}
              </h2>
              <div className="mt-2 flex flex-wrap items-start gap-2 text-sm">
                <div className="min-w-0">
                  <p className="text-muted-foreground">{copy.currentAddressLabel}</p>
                  <p className="break-all font-medium">
                    {currentSlug ? currentUrl : copy.noCurrentAddressLabel}
                  </p>
                </div>
                <span aria-hidden="true" className="pt-5 text-muted-foreground">
                  →
                </span>
                <div className="min-w-0">
                  <p className="text-muted-foreground">{copy.newAddressLabel}</p>
                  <p className="break-all font-medium">{nextUrl}</p>
                </div>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {currentSlug ? copy.oldAddressStopsServingLabel : copy.claimAddressNoteLabel}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setPendingSlug(null)}
                >
                  {copy.confirmDismissLabel}
                </Button>
                <Button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    if (pendingSlug !== null) void commitSave(pendingSlug);
                  }}
                >
                  {currentSlug ? copy.confirmRenameLabel : copy.confirmClaimLabel}
                </Button>
              </div>
            </section>
          ) : null}

          <Button type="submit" disabled={saving || pendingSlug !== null}>
            {saving ? labels.savingLabel : labels.saveLabel}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
