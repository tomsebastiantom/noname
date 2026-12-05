import { useEffect, useState } from "react";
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
};

type SiteDomainFormProps = ComponentCtx<SiteDomainLabels>;

type PanelState =
  | { status: "loading" }
  | { status: "ready"; slug: string }
  | { status: "failed"; error: string };

export function SiteDomainForm({ props }: SiteDomainFormProps) {
  const labels = props;
  const targetOrgId = labels.orgId?.trim() || null;
  const [panel, setPanel] = useState<PanelState>({ status: "loading" });
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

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

  async function handleSubmit() {
    const slug = draft.trim();
    setError(null);
    setSuccess(null);
    if (!slug) {
      // The server would answer 400 for this; not round-tripping an empty claim is the one rule worth
      // keeping here because it is not a vocabulary decision.
      setError(`${labels.slugLabel} — ${labels.hint}`);
      return;
    }
    setSaving(true);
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

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description && <CardDescription>{labels.description}</CardDescription>}
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
          className="flex flex-col gap-4"
        >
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

          <Button type="submit" disabled={saving}>
            {saving ? labels.savingLabel : labels.saveLabel}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
