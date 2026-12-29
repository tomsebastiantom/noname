import type { ContentEntryDto, ResourceLifecycle } from "@noname/contracts";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ContentEntryFieldInput } from "../../../components/content/content-entry-field-input";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  CONTENT_DEFAULT_LOCALE,
  type ContentPublishResult,
  type ContentTypeSchema,
  createContentEntry,
  deleteContentEntry,
  entryLabel,
  fetchRefBackrefs,
  getContentEntry,
  getContentType,
  isEditableField,
  listEnabledContentLocales,
  publishContentEntry,
  saveContentEntry,
} from "../../../documents/content-entries";
import { formatApiError } from "../../../lib/api";
import { formatTimeAgo } from "../../../lib/format-time-ago";
import {
  type DocumentOpRow,
  getDocumentLifecycle,
  listDocumentOps,
  setDocumentOwner,
  unarchiveDocument,
} from "../../../documents/document-ops";
import { formatCollectionId, parseCollectionId } from "../../document-folder";
import { DocumentAccessFields } from "../shared/DocumentAccessFields";
import {
  ResourceHistoryPanel,
  type ResourceHistoryEntry,
  type ResourceHistoryFilters,
} from "../shared/ResourceHistoryPanel";
import type { FolderAccessState } from "../shared/ScopeCollectionPicker";
import {
  fillContentTemplate,
  humanizeContentName,
  localeDisplayName,
  previewValue,
  titleCaseStatus,
} from "./content-admin-format";
import type { ContentEditorTarget } from "./content-admin-url";
import {
  type ContentEditorValues,
  type ContentLocalePublication,
  editorValuesForLocale,
  localizableFallbackHints,
  remainingDraftLocales,
  valuesEqual,
} from "./content-entry-editor-state";
import type { ContentEntryAdminLabels } from "./content-entry-types";
import { ContentPublishDialog, type PublishInput } from "./content-publish-dialog";

export interface ContentEntryEditorProps {
  target: ContentEditorTarget;
  labels: ContentEntryAdminLabels;
  /** Tenant/spec fallback when settings cannot be read. */
  fallbackLocale: string;
  canPublish: boolean;
  canManageAccess: boolean;
  canWrite: boolean;
  folderAccess: FolderAccessState;
  backHref: string;
  onBack: () => void;
  onLocaleChange: (locale: string) => void;
  onCreated: (id: string) => void;
  onSaved: () => void;
  onDeleted: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

function localeName(locale: string): string {
  const friendly = localeDisplayName(locale);
  return friendly === locale ? locale : `${friendly} (${locale})`;
}

function publicationStateLabel(
  locale: ContentLocalePublication | undefined,
  labels: ContentEntryAdminLabels,
): string {
  if (!locale) return "";
  switch (locale.state) {
    case "published":
      return labels.localeStatePublishedLabel;
    case "draft_changes":
      return labels.localeStateDraftChangesLabel;
    case "never_published":
      return labels.localeStateNeverPublishedLabel;
    case "invalid":
      return labels.localeStateInvalidLabel;
    default:
      return labels.localeStateDisabledLabel;
  }
}

function activeLocaleFor(
  requested: string | undefined,
  enabledLocales: string[],
  defaultLocale: string,
): string {
  if (requested && enabledLocales.includes(requested)) return requested;
  if (enabledLocales.includes(defaultLocale)) return defaultLocale;
  return enabledLocales[0] || defaultLocale;
}

function publishResultMessage(
  result: ContentPublishResult,
  labels: ContentEntryAdminLabels,
): string {
  const parts: string[] = [];
  if (result.publishedLocales.length > 0) {
    parts.push(
      fillContentTemplate(labels.publishResultPublishedTemplate, {
        locales: result.publishedLocales.join(", "),
      }),
    );
  } else {
    parts.push(labels.entryPublishedMessage);
  }
  if (result.sharedPublished) parts.push(labels.publishResultSharedTemplate);
  const remaining = remainingDraftLocales(result.entry.publication);
  if (remaining.length > 0) {
    parts.push(
      fillContentTemplate(labels.publishResultRemainingTemplate, {
        locales: remaining.join(", "),
      }),
    );
  } else {
    parts.push(labels.publishResultNoRemainingLabel);
  }
  return parts.join(" ");
}

function contentHistoryQuery(filters: ResourceHistoryFilters) {
  return {
    ...(filters.from ? { from: `${filters.from}T00:00:00.000Z` } : {}),
    ...(filters.to ? { to: `${filters.to}T23:59:59.999Z` } : {}),
    ...(filters.actor ? { actor: filters.actor } : {}),
    ...(filters.action ? { action: filters.action } : {}),
  };
}

export function ContentEntryEditor({
  target,
  labels,
  fallbackLocale,
  canPublish,
  canManageAccess,
  canWrite,
  folderAccess,
  backHref,
  onBack,
  onLocaleChange,
  onCreated,
  onSaved,
  onDeleted,
  onDirtyChange,
}: ContentEntryEditorProps) {
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [schema, setSchema] = useState<ContentTypeSchema | null>(null);
  const [entry, setEntry] = useState<ContentEntryDto | null>(null);
  const [locale, setLocale] = useState<string>(target.locale || fallbackLocale);
  const [defaultLocale, setDefaultLocale] = useState(fallbackLocale);
  const [enabledLocales, setEnabledLocales] = useState<string[]>([]);
  const [disabledLocales, setDisabledLocales] = useState<string[]>([]);
  const [values, setValues] = useState<ContentEditorValues>({});
  const [baseline, setBaseline] = useState<ContentEditorValues>({});
  const [folderInput, setFolderInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [history, setHistory] = useState<DocumentOpRow[]>([]);
  const [historyNextCursor, setHistoryNextCursor] = useState<string | null>(null);
  const [historyCursors, setHistoryCursors] = useState<Array<string | null>>([null]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyFilters, setHistoryFilters] = useState<ResourceHistoryFilters>({
    from: "",
    to: "",
    actor: "",
    action: "",
    changedField: "",
  });
  const [lifecycle, setLifecycle] = useState<ResourceLifecycle | null>(null);
  const [lifecycleSaving, setLifecycleSaving] = useState(false);
  const [unarchiving, setUnarchiving] = useState(false);
  const historyRequestRef = useRef(0);

  const loadedKeyRef = useRef<string | null>(null);
  const targetKey =
    target.kind === "new" ? `new:${target.type}` : `entry:${target.type}:${target.id}`;
  const targetId = target.kind === "entry" ? target.id : "";
  const loadKey = `${targetKey}:${loadNonce}`;
  const dirty = phase === "ready" && !valuesEqual(values, baseline);
  const busy = saving || publishing || deleting;

  // Load the editor once per entry/type; locale changes reuse the raw draft and publication data.
  useEffect(() => {
    if (loadedKeyRef.current === loadKey) return;
    let cancelled = false;
    setPhase("loading");
    setLoadError(null);
    setError(null);
    setSuccess(null);
    setPublishOpen(false);

    const run = async () => {
      const typeDef = await getContentType(target.type);
      if (cancelled) return;
      if (!typeDef) {
        throw new Error(
          fillContentTemplate(labels.contentTypeNotFoundTemplate, { contentType: target.type }),
        );
      }
      const typeSchema = typeDef.schema;
      let rawEntry: ContentEntryDto | null = null;
      let locales: string[];
      let nextDefaultLocale: string;
      let disabled: string[] = [];
      if (target.kind === "entry") {
        rawEntry = await getContentEntry(target.type, targetId);
        if (cancelled) return;
        const publication = rawEntry.publication;
        if (publication) {
          locales = publication.locales.filter((item) => item.enabled).map((item) => item.locale);
          disabled = publication.locales.filter((item) => !item.enabled).map((item) => item.locale);
          nextDefaultLocale = publication.defaultLocale;
        } else {
          const settings = await listEnabledContentLocales().catch(() => ({
            locales: [fallbackLocale],
            defaultLocale: fallbackLocale,
          }));
          locales = settings.locales.length > 0 ? settings.locales : [fallbackLocale];
          nextDefaultLocale = settings.defaultLocale || locales[0] || fallbackLocale;
        }
      } else {
        const settings = await listEnabledContentLocales().catch(() => ({
          locales: [fallbackLocale],
          defaultLocale: fallbackLocale,
        }));
        locales = settings.locales.length > 0 ? settings.locales : [fallbackLocale];
        nextDefaultLocale = settings.defaultLocale || locales[0] || fallbackLocale;
      }
      if (cancelled) return;
      if (locales.length === 0) {
        locales = [nextDefaultLocale || fallbackLocale];
      }
      const active = activeLocaleFor(target.locale, locales, nextDefaultLocale);
      const nextValues = editorValuesForLocale(rawEntry, typeSchema, active);
      loadedKeyRef.current = loadKey;
      setSchema(typeSchema);
      setEntry(rawEntry);
      setLocale(active);
      setDefaultLocale(nextDefaultLocale);
      setEnabledLocales(locales);
      setDisabledLocales(disabled);
      setValues(nextValues);
      setBaseline(nextValues);
      setFolderInput(formatCollectionId(rawEntry?.collectionId));
      setPhase("ready");
    };

    void run().catch((cause) => {
      if (cancelled) return;
      setLoadError(formatApiError(cause));
      setPhase("error");
    });
    return () => {
      cancelled = true;
    };
  }, [
    loadKey,
    target.kind,
    target.type,
    targetId,
    target.locale,
    fallbackLocale,
    labels.contentTypeNotFoundTemplate,
  ]);

  const fallbackHints = useMemo(
    () => (schema ? localizableFallbackHints(entry, schema, locale, defaultLocale) : {}),
    [entry, schema, locale, defaultLocale],
  );

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const fetchHistoryPage = async (
    cursor: string | null,
    filters: ResourceHistoryFilters,
    stack: Array<string | null>,
    index: number,
  ) => {
    if (!targetId) return;
    const request = ++historyRequestRef.current;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const page = await listDocumentOps(targetId, {
        ...contentHistoryQuery(filters),
        order: "desc",
        ...(cursor !== null ? { cursor } : {}),
      });
      if (request !== historyRequestRef.current) return;
      setHistory(page.items);
      setHistoryNextCursor(page.nextCursor);
      setHistoryCursors(stack);
      setHistoryIndex(index);
    } catch (cause) {
      if (request !== historyRequestRef.current) return;
      setHistoryError(formatApiError(cause));
    } finally {
      if (request === historyRequestRef.current) setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (phase !== "ready" || !targetId) return;
    const request = ++historyRequestRef.current;
    setHistoryLoading(true);
    setHistoryError(null);
    void Promise.all([
      listDocumentOps(targetId, {
        ...contentHistoryQuery(historyFilters),
        order: "desc",
      }),
      getDocumentLifecycle(targetId),
    ])
      .then(([page, nextLifecycle]) => {
        if (request !== historyRequestRef.current) return;
        setHistory(page.items);
        setHistoryNextCursor(page.nextCursor);
        setHistoryCursors([null]);
        setHistoryIndex(0);
        setLifecycle(nextLifecycle);
      })
      .catch((cause) => {
        if (request !== historyRequestRef.current) return;
        setHistoryError(formatApiError(cause));
      })
      .finally(() => {
        if (request === historyRequestRef.current) setHistoryLoading(false);
      });
    return () => {
      if (request === historyRequestRef.current) historyRequestRef.current += 1;
    };
  }, [phase, targetId, entry?.updatedAt, historyFilters]);

  // Guard a real page unload/refresh while edits are unsaved.
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // Persist/repair the locale query parameter once the effective locale is known.
  useEffect(() => {
    if (phase !== "ready") return;
    if (!schema) return;
    const requested = target.locale;
    if (!requested) {
      onLocaleChange(locale);
      return;
    }
    if (requested === locale) return;
    if (!enabledLocales.includes(requested)) {
      onLocaleChange(locale);
      return;
    }
    if (dirty && !window.confirm(labels.unsavedChangesConfirm)) {
      onLocaleChange(locale);
      return;
    }
    const nextValues = editorValuesForLocale(entry, schema, requested);
    setLocale(requested);
    setValues(nextValues);
    setBaseline(nextValues);
    setError(null);
  }, [
    phase,
    target.locale,
    locale,
    enabledLocales,
    dirty,
    labels.unsavedChangesConfirm,
    onLocaleChange,
    entry,
    schema,
  ]);

  const switchLocale = (next: string) => {
    if (next === locale) return;
    if (!schema) return;
    if (dirty && !window.confirm(labels.unsavedChangesConfirm)) return;
    const nextValues = editorValuesForLocale(entry, schema, next);
    setLocale(next);
    setValues(nextValues);
    setBaseline(nextValues);
    setError(null);
    setSuccess(null);
    onDirtyChange(false);
    onLocaleChange(next);
  };

  const applySavedEntry = (saved: ContentEntryDto) => {
    if (!schema) return;
    setEntry(saved);
    const nextValues = editorValuesForLocale(saved, schema, locale);
    setValues(nextValues);
    setBaseline(nextValues);
    setFolderInput(formatCollectionId(saved.collectionId));
  };

  const updateEntryFromPublish = (nextEntry: ContentEntryDto) => {
    setEntry(nextEntry);
    if (schema) {
      const nextValues = editorValuesForLocale(nextEntry, schema, locale);
      setValues(nextValues);
      setBaseline(nextValues);
    }
    setFolderInput(formatCollectionId(nextEntry.collectionId));
  };

  const saveDraft = async (): Promise<ContentEntryDto | null> => {
    if (!schema || busy) return null;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      if (target.kind === "new") {
        const id = await createContentEntry({
          contentType: target.type,
          schema,
          values,
          locale,
          collectionId: parseCollectionId(folderInput),
        });
        const created = await getContentEntry(target.type, id);
        loadedKeyRef.current = `entry:${target.type}:${id}`;
        setEntry(created);
        const nextValues = editorValuesForLocale(created, schema, locale);
        setValues(nextValues);
        setBaseline(nextValues);
        setFolderInput(formatCollectionId(created.collectionId));
        setSuccess(labels.entryCreatedMessage);
        onDirtyChange(false);
        onCreated(id);
        onSaved();
        return created;
      }
      const saved = await saveContentEntry({
        contentType: target.type,
        id: target.id,
        schema,
        values,
        locale,
        collectionId: parseCollectionId(folderInput),
      });
      applySavedEntry(saved);
      setSuccess(labels.entrySavedMessage);
      onSaved();
      return saved;
    } catch (cause) {
      setError(formatApiError(cause));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const openPublishDialog = async () => {
    if (target.kind !== "entry" || busy || !canPublish) return;
    setPublishError(null);
    let current = entry;
    if (dirty) {
      // Publish reviews the saved draft revision; saving here is still a draft-only write. The
      // dialog opens only after the fresh publication summary exists and still requires confirm.
      current = await saveDraft();
      if (!current) return;
    }
    if (!current?.publication) {
      setPublishOpen(false);
      setError(labels.entryNotFoundLabel);
      return;
    }
    setPublishOpen(true);
  };

  const publish = async (request: PublishInput) => {
    if (target.kind !== "entry" || !entry || !schema || publishing) return;
    setPublishing(true);
    setPublishError(null);
    try {
      const result = await publishContentEntry(target.type, target.id, {
        ...request,
        expectedRevision: entry.revision,
      });
      updateEntryFromPublish(result.entry);
      setPublishOpen(false);
      setSuccess(publishResultMessage(result, labels));
      setError(null);
      onSaved();
    } catch (cause) {
      setPublishError(formatApiError(cause));
    } finally {
      setPublishing(false);
    }
  };

  const deleteEntry = async () => {
    if (target.kind !== "entry" || !entry || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      let message = labels.deleteConfirmMessage;
      try {
        const backrefs = await fetchRefBackrefs(entry.id, { limit: 200 });
        const hits = backrefs.items;
        if (hits.length > 0) {
          const lines = hits
            .slice(0, 8)
            .map((hit) => `• ${hit.type}/${hit.key} (${hit.fieldPath})`)
            .join("\n");
          const moreCount = backrefs.nextCursor ? `${hits.length - 8}+` : hits.length - 8;
          const more =
            hits.length > 8 || backrefs.nextCursor
              ? `\n${fillContentTemplate(labels.deleteBackrefsMoreTemplate, {
                  count: moreCount,
                })}`
              : "";
          message += `\n\n${fillContentTemplate(labels.deleteBackrefsHeadingTemplate, {
            count: backrefs.nextCursor ? `${hits.length}+` : hits.length,
          })}\n${lines}${more}`;
        }
      } catch {
        // A failed backref preview must not block the explicit delete confirmation.
      }
      if (!window.confirm(message)) return;
      await deleteContentEntry(target.type, entry.id);
      onDirtyChange(false);
      onDeleted();
    } catch (cause) {
      setError(formatApiError(cause));
    } finally {
      setDeleting(false);
    }
  };

  const handleBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    if (dirty && !window.confirm(labels.unsavedChangesConfirm)) return;
    onDirtyChange(false);
    onBack();
  };

  const historyEntries: ResourceHistoryEntry[] = history.map((op) => ({
    id: op.id,
    revision:
      op.operation === "publish"
        ? (op.sourceRevision ?? op.documentRevision ?? op.serverVersion)
        : (op.documentRevision ?? op.serverVersion),
    actor: { type: op.actorType, id: op.actorId },
    createdAt: op.createdAt,
    action: op.operation,
    changes: op.changes,
  }));

  const applyHistoryFilters = (next: ResourceHistoryFilters) => {
    setHistoryCursors([null]);
    setHistoryIndex(0);
    setHistoryFilters(next);
  };

  const assignOwner = async () => {
    if (!targetId) return;
    setLifecycleSaving(true);
    setHistoryError(null);
    try {
      setLifecycle(await setDocumentOwner(targetId));
      const refreshed = await getContentEntry(target.type, targetId);
      if (refreshed) setEntry(refreshed);
      await fetchHistoryPage(null, historyFilters, [null], 0);
    } catch (cause) {
      setHistoryError(formatApiError(cause));
    } finally {
      setLifecycleSaving(false);
    }
  };

  const clearOwner = async () => {
    if (!targetId) return;
    setLifecycleSaving(true);
    setHistoryError(null);
    try {
      setLifecycle(await setDocumentOwner(targetId, null));
      const refreshed = await getContentEntry(target.type, targetId);
      if (refreshed) setEntry(refreshed);
      await fetchHistoryPage(null, historyFilters, [null], 0);
    } catch (cause) {
      setHistoryError(formatApiError(cause));
    } finally {
      setLifecycleSaving(false);
    }
  };

  const unarchiveCurrent = async () => {
    if (target.kind !== "entry" || !entry || unarchiving) return;
    setUnarchiving(true);
    setHistoryError(null);
    try {
      await unarchiveDocument(entry.id);
      const next = await getContentEntry(target.type, target.id);
      if (!next) throw new Error(labels.entryNotFoundLabel);
      if (schema) applySavedEntry(next);
      else setEntry(next);
      setSuccess(labels.entrySavedMessage);
      onSaved();
    } catch (cause) {
      setHistoryError(formatApiError(cause));
    } finally {
      setUnarchiving(false);
    }
  };

  const editableFields = schema?.fields.filter((field) => isEditableField(field.type)) ?? [];
  const sharedFields = editableFields.filter((field) => !field.isLocalizable);
  const localizableFields = editableFields.filter((field) => field.isLocalizable);
  const skippedFields = (schema?.fields ?? []).filter((field) => !isEditableField(field.type));
  const isNew = target.kind === "new" || !entry;
  const title =
    entry && schema
      ? entryLabel(entry, schema, locale, defaultLocale) || labels.untitledEntryLabel
      : isNew
        ? labels.newEntryLabel
        : labels.untitledEntryLabel;
  const publicationForLocale = (candidate: string) =>
    entry?.publication?.locales.find((item) => item.locale === candidate);
  const singleLocale = enabledLocales.length === 1 ? enabledLocales[0] : null;
  const singleLocaleState = singleLocale
    ? publicationStateLabel(publicationForLocale(singleLocale), labels)
    : "";
  const tabPanelProps =
    enabledLocales.length > 1
      ? { role: "tabpanel" as const, "aria-labelledby": `content-locale-tab-${locale}` }
      : {};

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-3">
        <a
          href={backHref}
          className="w-fit text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          onClick={handleBack}
        >
          {labels.backToEntriesLabel}
        </a>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 break-words text-2xl font-semibold">{title}</h1>
              <Badge variant={entry?.status === "published" ? "success" : "secondary"}>
                {titleCaseStatus(entry?.status ?? "draft")}
              </Badge>
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{humanizeContentName(target.type)}</span>
              <span className="font-mono text-xs">{target.type}</span>
              {locale ? <span aria-hidden>·</span> : null}
              <span>{localeName(locale)}</span>
            </p>
          </div>
        </div>
      </header>

      {phase === "loading" ? (
        <div role="status" aria-label={labels.editorLoadingLabel} className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">{labels.editorLoadingLabel}</p>
          {["a", "b", "c", "d"].map((skeleton) => (
            <div key={skeleton} className="h-10 w-full max-w-3xl animate-pulse rounded bg-muted" />
          ))}
        </div>
      ) : phase === "error" ? (
        <>
          <Alert variant="destructive">
            <AlertDescription>{loadError ?? labels.entryNotFoundLabel}</AlertDescription>
          </Alert>
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => setLoadNonce((nonce) => nonce + 1)}
            >
              {labels.retryLabel}
            </Button>
          </div>
        </>
      ) : schema ? (
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveDraft();
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant={isNew ? "default" : "outline"} disabled={busy}>
              {saving
                ? labels.savingLabel
                : isNew
                  ? labels.createDraftLabel
                  : labels.saveDraftLabel}
            </Button>
            {canPublish && !isNew ? (
              <Button
                type="button"
                variant="default"
                disabled={busy || !entry?.publication}
                onClick={() => void openPublishDialog()}
              >
                {publishing ? labels.publishingLabel : labels.publishLabel}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="ml-auto text-destructive"
              disabled={busy || isNew}
              onClick={() => void deleteEntry()}
            >
              {deleting ? labels.deletingLabel : labels.deleteLabel}
            </Button>
          </div>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {success ? (
            <Alert>
              <AlertDescription>{success}</AlertDescription>
            </Alert>
          ) : null}

          {enabledLocales.length > 1 ? (
            <div
              role="tablist"
              aria-label={labels.localeTabsLabel}
              className="flex flex-wrap gap-1 border-b border-border"
            >
              {enabledLocales.map((candidate) => {
                const isActive = candidate === locale;
                const publication = publicationForLocale(candidate);
                const state = publicationStateLabel(publication, labels);
                return (
                  <button
                    key={candidate}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    disabled={busy}
                    id={`content-locale-tab-${candidate}`}
                    aria-controls="content-locale-panel"
                    onClick={() => switchLocale(candidate)}
                    className={`-mb-px flex flex-col items-start rounded-t-md border border-b-0 px-3 py-2 text-left text-sm ${
                      isActive
                        ? "border-border bg-background font-medium"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <span>{localeDisplayName(candidate)}</span>
                    <span className="flex items-center gap-1 text-[11px] font-normal text-muted-foreground">
                      <span className="font-mono">{candidate}</span>
                      {state ? <span>· {state}</span> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : enabledLocales.length === 1 ? (
            <p className="flex items-center gap-2 border-b border-border pb-2 text-sm">
              <span>{localeDisplayName(locale)}</span>
              <span className="font-mono text-xs text-muted-foreground">{locale}</span>
              {singleLocaleState ? (
                <span className="text-xs text-muted-foreground">· {singleLocaleState}</span>
              ) : null}
            </p>
          ) : null}
          {disabledLocales.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {fillContentTemplate(labels.disabledLocalesTemplate, {
                locales: disabledLocales.join(", "),
              })}
            </p>
          ) : null}

          <div id="content-locale-panel" {...tabPanelProps} className="flex flex-col gap-6">
            {sharedFields.length > 0 ? (
              <section className="flex flex-col gap-4 rounded-lg border border-border p-4">
                <div>
                  <h2 className="text-base font-semibold">{labels.sharedFieldsHeading}</h2>
                  <p className="text-sm text-muted-foreground">{labels.sharedFieldsDescription}</p>
                </div>
                {sharedFields.map((field) => (
                  <ContentEntryFieldInput
                    key={field.key}
                    field={field}
                    contentType={target.type}
                    locale={locale}
                    value={values[field.key] ?? ""}
                    onChange={(next) => setValues((current) => ({ ...current, [field.key]: next }))}
                    mediaLabels={labels}
                    referenceLabels={labels}
                    contentFieldLabels={labels}
                    richTextLabels={labels}
                    contentDocumentId={entry?.id ?? null}
                  />
                ))}
              </section>
            ) : null}

            {localizableFields.length > 0 ? (
              <section className="flex flex-col gap-4 rounded-lg border border-border p-4">
                <div>
                  <h2 className="text-base font-semibold">
                    {fillContentTemplate(labels.localeFieldsHeadingTemplate, {
                      locale: localeName(locale),
                    })}
                  </h2>
                  <p className="text-sm text-muted-foreground">{labels.localeFieldsDescription}</p>
                </div>
                {localizableFields.map((field) => {
                  const hint = fallbackHints[field.key];
                  const hintText = hint
                    ? fillContentTemplate(
                        hint.preview
                          ? labels.localizableFallbackTemplate
                          : labels.localizableFallbackEmptyTemplate,
                        {
                          locale: localeName(locale),
                          fallbackLocale: localeName(hint.fallbackLocale),
                          preview: previewValue(hint.preview),
                        },
                      )
                    : null;
                  return (
                    <div key={field.key} className="flex flex-col gap-1">
                      <ContentEntryFieldInput
                        field={field}
                        contentType={target.type}
                        locale={locale}
                        value={values[field.key] ?? ""}
                        onChange={(next) =>
                          setValues((current) => ({ ...current, [field.key]: next }))
                        }
                        mediaLabels={labels}
                        referenceLabels={labels}
                        contentFieldLabels={labels}
                        richTextLabels={labels}
                        contentDocumentId={entry?.id ?? null}
                      />
                      {hintText ? (
                        <p className="text-xs text-muted-foreground">{hintText}</p>
                      ) : null}
                    </div>
                  );
                })}
              </section>
            ) : null}
          </div>

          <DocumentAccessFields
            folderFieldId="content-entry-tags"
            folderInput={folderInput}
            onFolderInputChange={setFolderInput}
            labels={labels}
            documentId={entry?.id ?? undefined}
            showShare={canManageAccess && !isNew}
            folderAccess={folderAccess}
          />

          {!isNew && schema ? (
            <ResourceHistoryPanel
              labels={labels}
              previousLabel={labels.previousLabel}
              nextLabel={labels.nextLabel}
              entries={historyEntries}
              lifecycle={lifecycle}
              loading={historyLoading || lifecycleSaving}
              error={historyError}
              filters={historyFilters}
              hasPrevious={historyIndex > 0}
              hasNext={Boolean(historyNextCursor)}
              canWrite={canWrite}
              unarchiving={unarchiving}
              onApplyFilters={applyHistoryFilters}
              onClearFilters={() =>
                applyHistoryFilters({
                  from: "",
                  to: "",
                  actor: "",
                  action: "",
                  changedField: "",
                })
              }
              onPrevious={() => {
                if (historyIndex <= 0) return;
                const cursor = historyCursors[historyIndex - 1] ?? null;
                void fetchHistoryPage(
                  cursor,
                  historyFilters,
                  historyCursors.slice(0, historyIndex),
                  historyIndex - 1,
                );
              }}
              onNext={() => {
                if (!historyNextCursor) return;
                const stack = [...historyCursors.slice(0, historyIndex + 1), historyNextCursor];
                void fetchHistoryPage(historyNextCursor, historyFilters, stack, historyIndex + 1);
              }}
              onAssignOwner={() => void assignOwner()}
              onClearOwner={() => void clearOwner()}
              onUnarchive={() => void unarchiveCurrent()}
            />
          ) : null}

          {skippedFields.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {fillContentTemplate(labels.notEditableFieldsTemplate, {
                fields: skippedFields.map((field) => field.label || field.key).join(", "),
              })}
            </p>
          ) : null}

          {entry?.updatedAt ? (
            <p className="text-xs text-muted-foreground">
              <time dateTime={entry.updatedAt}>{formatTimeAgo(entry.updatedAt)}</time>
            </p>
          ) : null}
        </form>
      ) : null}

      {publishOpen && entry?.publication && schema ? (
        <ContentPublishDialog
          publication={entry.publication}
          currentLocale={locale}
          schema={schema}
          labels={labels}
          busy={publishing}
          error={publishError}
          onClose={() => {
            if (publishing) return;
            setPublishOpen(false);
            setPublishError(null);
          }}
          onPublish={(request) => void publish(request)}
        />
      ) : null}
    </div>
  );
}

export { CONTENT_DEFAULT_LOCALE };
