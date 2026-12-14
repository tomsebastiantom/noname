import { useStateValue } from "@json-render/react";
import { useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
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
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { type PageTreeEntry, ROUTING_DEFAULT_LOCALE } from "../../../data/routing-entries";
import { AdminWriteScope } from "../shared/AdminWriteScope";

function emptyEntry(): PageTreeEntry {
  return {
    id: `entry-${Date.now()}`,
    pageId: "",
    slug: { [ROUTING_DEFAULT_LOCALE]: "/" },
  };
}

type PageTreeConfig = {
  locale: string;
  pageDocumentsHref: string;
};

type PageTreeLabels = {
  title: string;
  description: string | null;
  saveTreeLabel: string;
  savingTreeLabel: string;
  treeSavedMessage: string;
  addEntryLabel: string;
  removeEntryLabel: string;
  pageDocumentsLinkLabel: string;
  treeLoadingLabel: string;
  forbiddenLabel: string;
  emptyMessage: string;
  entryTitleTemplate: string;
  entryDescription: string;
  entryIdLabel: string;
  pageDocumentKeyLabel: string;
  pageDocumentKeyPlaceholder: string;
  urlSlugLabelTemplate: string;
  urlSlugPlaceholder: string;
  treeStatusTemplate: string;
};

type PageTreeAdminProps = ComponentCtx<PageTreeConfig & PageTreeLabels>;

function PageTreeFields({
  initialEntries,
  locale,
  labels,
  loadError,
  pageDocumentsHref,
}: {
  initialEntries: PageTreeEntry[];
  locale: string;
  labels: PageTreeLabels;
  loadError: string | null | undefined;
  pageDocumentsHref: string;
}) {
  const { submit, pending, error, success } = useCatalogSubmit();
  const [entries, setEntries] = useState<PageTreeEntry[]>(initialEntries);

  async function handleSave() {
    await submit({
      action: "saveMainTree",
      params: { pages: entries },
      successMessage: labels.treeSavedMessage,
    });
  }

  function updateEntry(index: number, patch: Partial<PageTreeEntry>) {
    setEntries((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function updateSlug(index: number, slug: string) {
    setEntries((rows) =>
      rows.map((row, i) => (i === index ? { ...row, slug: { ...row.slug, [locale]: slug } } : row)),
    );
  }

  const displayError = mergeCatalogError(error, loadError);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void handleSave();
      }}
      className="space-y-4"
    >
      {entries.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {labels.emptyMessage}
          </CardContent>
        </Card>
      ) : (
        entries.map((entry, index) => (
          <Card key={entry.id}>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {labels.entryTitleTemplate.replace("{index}", String(index + 1))}
              </CardTitle>
              <CardDescription>{labels.entryDescription}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`entry-id-${index}`}>{labels.entryIdLabel}</Label>
                <Input
                  id={`entry-id-${index}`}
                  value={entry.id}
                  onChange={(e) => updateEntry(index, { id: e.target.value })}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`page-id-${index}`}>{labels.pageDocumentKeyLabel}</Label>
                <Input
                  id={`page-id-${index}`}
                  value={entry.pageId}
                  onChange={(e) => updateEntry(index, { pageId: e.target.value })}
                  placeholder={labels.pageDocumentKeyPlaceholder}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor={`slug-${index}`}>
                  {labels.urlSlugLabelTemplate.replace("{locale}", locale)}
                </Label>
                <Input
                  id={`slug-${index}`}
                  value={entry.slug[locale] ?? ""}
                  onChange={(e) => updateSlug(index, e.target.value)}
                  placeholder={labels.urlSlugPlaceholder}
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEntries((rows) => rows.filter((_, i) => i !== index))}
                >
                  {labels.removeEntryLabel}
                </Button>
              </div>
            </CardContent>
          </Card>
        ))
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setEntries((rows) => [...rows, emptyEntry()])}
        >
          {labels.addEntryLabel}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? labels.savingTreeLabel : labels.saveTreeLabel}
        </Button>
        <a
          href={pageDocumentsHref}
          className="inline-flex items-center text-sm text-primary hover:underline"
        >
          {labels.pageDocumentsLinkLabel}
        </a>
      </div>

      {displayError ? (
        <Alert variant="destructive">
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}

function PageTreeAdminBody({ props }: PageTreeAdminProps) {
  const labels = props;
  const locale = props.locale || ROUTING_DEFAULT_LOCALE;

  const treePages = useStateValue(ADMIN_STATE.routing.treePages) as PageTreeEntry[] | undefined;
  const treeStatus = useStateValue(ADMIN_STATE.routing.treeStatus) as string | null | undefined;
  const treeLoadedAt = useStateValue(ADMIN_STATE.routing.treeLoadedAt) as number | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.routing.treeLoading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.routing.treeError) as string | null | undefined;

  useMountAction("loadMainTree");

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.treeLoadingLabel}</p>;
  }

  return (
    <div className="max-w-3xl">
      {labels.description ? (
        <p className="mb-4 text-sm text-muted-foreground">{labels.description}</p>
      ) : null}

      {treeStatus ? (
        <p className="mb-4 text-xs text-muted-foreground">
          {labels.treeStatusTemplate.replace("{status}", treeStatus)}
        </p>
      ) : null}

      <PageTreeFields
        key={treeLoadedAt ?? "loading"}
        initialEntries={treePages ?? []}
        locale={locale}
        labels={labels}
        loadError={loadError}
        pageDocumentsHref={props.pageDocumentsHref}
      />
    </div>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the tree editor
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function PageTreeAdmin(props: PageTreeAdminProps) {
  const write = useAdminRouteState("pages");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <PageTreeAdminBody {...props} />
    </AdminWriteScope>
  );
}
