import { useStateStore } from "@json-render/react";
import type { ContentTypeSchema } from "@noname/documents";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { CatalogSubmit } from "../../../core/use-catalog-submit";
import type { ContentEntryRow, InboundRefHit } from "../../../documents/content-entries";
import { formatCollectionId, parseCollectionId } from "../../document-folder";

type LoadedEntryFields = {
  contentType: string;
  id: string;
  locale: string;
  loadedAt: number;
  values: Record<string, string>;
};

type LoadedBackrefs = {
  documentId: string;
  loadedAt: number;
  hits: InboundRefHit[];
};

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

export function useContentEntryAdminActions(options: {
  catalog: CatalogSubmit;
  contentType: string;
  locale: string;
  schema: ContentTypeSchema | null;
  values: Record<string, string>;
  folderInput: string;
  selectedId: string | null;
  localEntries: ContentEntryRow[];
  messages: {
    entryCreatedMessage: string;
    entrySavedMessage: string;
    entryPublishedMessage: string;
    entryDeletedMessage: string;
    deleteConfirmMessage: string;
    deleteBackrefsHeadingTemplate: string;
    deleteBackrefsMoreTemplate: string;
  };
  setCreating: (value: boolean) => void;
  setSaving: (value: boolean) => void;
  setPublishing: (value: boolean) => void;
  setDeleting: (value: boolean) => void;
  setSelectedId: (value: string | null) => void;
  setStatus: (value: string) => void;
  setLocalEntries: (rows: ContentEntryRow[]) => void;
  setValues: (values: Record<string, string>) => void;
  setFolderInput: (value: string) => void;
  reloadContent: () => Promise<void>;
}) {
  const {
    catalog,
    contentType,
    locale,
    schema,
    values,
    folderInput,
    selectedId,
    localEntries,
    messages,
    setCreating,
    setSaving,
    setPublishing,
    setDeleting,
    setSelectedId,
    setStatus,
    setLocalEntries,
    setValues,
    setFolderInput,
    reloadContent,
  } = options;

  const { submit, run, reset, setError, executeAction } = catalog;
  const { get } = useStateStore();

  async function selectEntry(id: string) {
    if (!schema || !contentType) return;
    reset();
    setSelectedId(id);
    const row = localEntries.find((e) => e.id === id);
    setStatus(row?.status ?? "draft");
    try {
      await executeAction("loadContentEntryFields", { contentType, id, locale });
      const loaded = get(ADMIN_STATE.content.entryFields) as LoadedEntryFields | undefined;
      setValues(
        loaded && loaded.contentType === contentType && loaded.id === id && loaded.locale === locale
          ? loaded.values
          : {},
      );
      setFolderInput(formatCollectionId(row?.collectionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onCreate() {
    if (!schema || !contentType) return;

    await submit({
      action: "createContentEntry",
      params: { contentType, schema, values, locale, collectionId: parseCollectionId(folderInput) },
      successMessage: messages.entryCreatedMessage,
      onPendingChange: setCreating,
      onSuccess: async () => {
        const previousIds = new Set(localEntries.map((row) => row.id));
        await executeAction("listContentEntries", { contentType });
        const rows = (get(ADMIN_STATE.content.entries) as ContentEntryRow[] | undefined) ?? [];
        setLocalEntries(rows);
        const created = rows.find((row) => !previousIds.has(row.id));
        if (created) setSelectedId(created.id);
        setStatus("draft");
      },
    });
  }

  async function onSave() {
    if (!selectedId || !schema || !contentType) return;

    await submit({
      action: "saveContentEntry",
      params: {
        contentType,
        id: selectedId,
        schema,
        values,
        locale,
        collectionId: parseCollectionId(folderInput),
      },
      successMessage: messages.entrySavedMessage,
      onPendingChange: setSaving,
      onSuccess: async () => {
        await executeAction("listContentEntries", { contentType });
        const rows = (get(ADMIN_STATE.content.entries) as ContentEntryRow[] | undefined) ?? [];
        setLocalEntries(rows);
        // The entry-level badge is the server's status; saving a draft never pretends it was published or demoted.
        const current = rows.find((row) => row.id === selectedId);
        if (current) setStatus(current.status);
      },
    });
  }

  async function onPublish() {
    if (!selectedId || !schema || !contentType) return;

    await run(
      async () => {
        await executeAction("saveContentEntry", {
          contentType,
          id: selectedId,
          schema,
          values,
          locale,
          collectionId: parseCollectionId(folderInput),
        });
        // The save created a new draft revision; publish exactly that revision for every enabled locale.
        await executeAction("listContentEntries", { contentType });
        const rows = (get(ADMIN_STATE.content.entries) as ContentEntryRow[] | undefined) ?? [];
        const current = rows.find((row) => row.id === selectedId);
        if (!current) throw new Error("The saved content entry was not found after reload");
        await executeAction("publishContentEntry", {
          contentType,
          id: selectedId,
          all: true,
          expectedRevision: current.revision,
        });
      },
      {
        successMessage: messages.entryPublishedMessage,
        onPendingChange: setPublishing,
        onSuccess: async () => {
          await executeAction("listContentEntries", { contentType });
          const nextRows =
            (get(ADMIN_STATE.content.entries) as ContentEntryRow[] | undefined) ?? [];
          setLocalEntries(nextRows);
          const published = nextRows.find((row) => row.id === selectedId);
          if (published) setStatus(published.status);
        },
      },
    );
  }

  async function onDelete() {
    if (!selectedId || !contentType) return;

    await run(
      async () => {
        await executeAction("loadContentBackrefs", { documentId: selectedId });
        const loadedBackrefs = get(ADMIN_STATE.content.backrefs) as LoadedBackrefs | undefined;
        const backrefs = loadedBackrefs?.documentId === selectedId ? loadedBackrefs.hits : [];
        let message = messages.deleteConfirmMessage;
        if (backrefs.length > 0) {
          const lines = backrefs
            .slice(0, 8)
            .map((hit) => `• ${hit.type}/${hit.key} (${hit.fieldPath})`)
            .join("\n");
          const more =
            backrefs.length > 8
              ? `\n${fillTemplate(messages.deleteBackrefsMoreTemplate, {
                  count: backrefs.length - 8,
                })}`
              : "";
          message += `\n\n${fillTemplate(messages.deleteBackrefsHeadingTemplate, {
            count: backrefs.length,
          })}\n${lines}${more}`;
        }
        if (!window.confirm(message)) return;

        await executeAction("deleteContentEntry", { contentType, id: selectedId });
        await reloadContent();
      },
      {
        successMessage: messages.entryDeletedMessage,
        onPendingChange: setDeleting,
      },
    );
  }

  return { selectEntry, onCreate, onSave, onPublish, onDelete };
}
