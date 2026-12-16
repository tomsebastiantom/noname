import { useActions, useStateStore, useStateValue } from "@json-render/react";
import {
  emptyRichTextDocument,
  parseRichTextConstraints,
  parseRichTextFieldValue,
  type RichTextDocument,
  richTextToolbarFlags,
  serializeRichTextFieldValue,
} from "@noname/documents";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import { Table } from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import Underline from "@tiptap/extension-underline";
import { type Editor, EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useMemo, useRef, useState } from "react";
import { ADMIN_STATE } from "../../core/admin-state";
import { useMountAction } from "../../core/components/MountAction";
import { createContentAssetUploader } from "../../core/uploads/content/content-asset-uploader";
import {
  type AssetSummary,
  type ContentAdminEntryDto,
  listContentEntriesPage,
} from "../../documents/content-entries";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { shouldEnableCollab } from "./collab-scope";
import "./rich-text-editor.css";
import type { MediaFieldLabels } from "../content/MediaFieldInput";
import { richTextToTipTapJson, tipTapJsonToRichText } from "./tiptap-bridge";
import {
  EmbeddedAssetBlock,
  EmbeddedAssetInline,
  EmbeddedEntryBlock,
  EmbeddedEntryInline,
  EmbeddedVideoBlock,
} from "./tiptap-extensions";
import { PasteSanitize } from "./tiptap-paste-sanitize";
import {
  type RichTextCollabBinding,
  richTextCollabExtensions,
  useRichTextCollab,
} from "./use-rich-text-collab";

export type RichTextEditorLabels = {
  richTextPlaceholder: string;
  richTextLinkPrompt: string;
  richTextLinkDefault: string;
  richTextBoldLabel: string;
  richTextItalicLabel: string;
  richTextUnderlineLabel: string;
  richTextHeading2Label: string;
  richTextBulletListLabel: string;
  richTextOrderedListLabel: string;
  richTextQuoteLabel: string;
  richTextCodeLabel: string;
  richTextLinkLabel: string;
  richTextHorizontalRuleLabel: string;
  richTextTableLabel: string;
  richTextAssetBlockLabel: string;
  richTextAssetInlineLabel: string;
  richTextEntryBlockLabel: string;
  richTextEntryInlineLabel: string;
  richTextVideoBlockLabel: string;
  richTextInsertAssetBlockTitle: string;
  richTextInsertInlineAssetTitle: string;
  richTextInsertVideoBlockTitle: string;
  richTextInsertEntryBlockTitle: string;
  richTextInsertInlineEntryTitle: string;
  richTextCloseLabel: string;
  richTextEntryTypePlaceholder: string;
  richTextEntrySearchLabel: string;
  richTextEntrySearchPlaceholder: string;
  richTextEntryLoadingLabel: string;
  richTextEntryEmptyLabel: string;
  richTextEntryNoMatchesLabel: string;
  richTextEntryPreviousLabel: string;
  richTextEntryNextLabel: string;
  richTextCollabOfflineNote: string;
  richTextCollabConnectingLabel: string;
  richTextCollabLiveNote: string;
  richTextCollabSyncingNote: string;
};

function parseInitialDocument(raw: string): RichTextDocument {
  if (!raw.trim()) return emptyRichTextDocument();
  return parseRichTextFieldValue(raw) ?? emptyRichTextDocument();
}

function ToolbarButton({
  active,
  onClick,
  children,
}: Readonly<{ active?: boolean; onClick: () => void; children: React.ReactNode }>) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className={active ? "is-active h-8 px-2" : "h-8 px-2"}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

type RichTextEditorChromeProps = Readonly<{
  label: string;
  required?: boolean;
  editor: Editor | null;
  referenceTarget?: string;
  mediaLabels: MediaFieldLabels;
  labels: RichTextEditorLabels;
  requiredSuffix: string;
  constraints?: Record<string, unknown>;
  onFocus?: () => void;
  collabStatusNote?: string;
}>;

function buildBaseExtensions(disableUndo: boolean, placeholder: string) {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      link: false,
      underline: false,
      ...(disableUndo ? { undoRedo: false } : {}),
    }),
    Underline,
    Link.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
    Placeholder.configure({ placeholder }),
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    EmbeddedAssetBlock,
    EmbeddedEntryBlock,
    EmbeddedVideoBlock,
    EmbeddedAssetInline,
    EmbeddedEntryInline,
    PasteSanitize,
  ];
}

/** Toolbar, pickers, and ProseMirror surface — editor instance comes from parent. */
function RichTextEditorChrome({
  label,
  required,
  editor,
  referenceTarget,
  mediaLabels,
  labels,
  requiredSuffix,
  constraints,
  onFocus,
  collabStatusNote,
}: RichTextEditorChromeProps) {
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetInlinePickerOpen, setAssetInlinePickerOpen] = useState(false);
  const [entryPickerOpen, setEntryPickerOpen] = useState(false);
  const [entryInlinePickerOpen, setEntryInlinePickerOpen] = useState(false);
  const [videoPickerOpen, setVideoPickerOpen] = useState(false);
  const [entryType, setEntryType] = useState(referenceTarget ?? "");
  const toolbar = useMemo(
    () => richTextToolbarFlags(parseRichTextConstraints(constraints)),
    [constraints],
  );

  function insertAssetBlock(documentId: string, altText?: string) {
    editor
      ?.chain()
      .focus()
      .insertContent({
        type: "embeddedAssetBlock",
        attrs: { documentId, altText: altText ?? "" },
      })
      .run();
    setAssetPickerOpen(false);
  }

  function insertAssetInline(documentId: string, altText?: string) {
    editor
      ?.chain()
      .focus()
      .insertContent({
        type: "embeddedAssetInline",
        attrs: { documentId, altText: altText ?? "" },
      })
      .run();
    setAssetInlinePickerOpen(false);
  }

  function insertEntryBlock(documentId: string, contentType: string) {
    editor
      ?.chain()
      .focus()
      .insertContent({
        type: "embeddedEntryBlock",
        attrs: { documentId, contentType },
      })
      .run();
    setEntryPickerOpen(false);
  }

  function insertEntryInline(documentId: string, contentType: string) {
    editor
      ?.chain()
      .focus()
      .insertContent({
        type: "embeddedEntryInline",
        attrs: { documentId, contentType },
      })
      .run();
    setEntryInlinePickerOpen(false);
  }

  function insertVideo(documentId: string, caption?: string) {
    editor
      ?.chain()
      .focus()
      .insertContent({
        type: "embeddedVideoBlock",
        attrs: { documentId, caption: caption ?? "" },
      })
      .run();
    setVideoPickerOpen(false);
  }

  function promptLink() {
    const previous = editor?.getAttributes("link").href as string | undefined;
    const href = window.prompt(labels.richTextLinkPrompt, previous ?? labels.richTextLinkDefault);
    if (href === null) return;
    if (href === "") {
      editor?.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor?.chain().focus().extendMarkRange("link").setLink({ href }).run();
  }

  return (
    <div className="flex flex-col gap-2">
      <Label>
        {label}
        {required ? requiredSuffix : ""}
        {collabStatusNote ? (
          <span className="ml-2 text-xs font-normal text-muted-foreground">{collabStatusNote}</span>
        ) : null}
      </Label>
      <div
        className="rich-text-editor rounded-md border border-input bg-background"
        onFocusCapture={onFocus}
      >
        <div className="rich-text-toolbar flex flex-wrap gap-1 border-b border-input p-1">
          {toolbar.bold && (
            <ToolbarButton
              active={editor?.isActive("bold")}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              {labels.richTextBoldLabel}
            </ToolbarButton>
          )}
          {toolbar.italic && (
            <ToolbarButton
              active={editor?.isActive("italic")}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              {labels.richTextItalicLabel}
            </ToolbarButton>
          )}
          {toolbar.underline && (
            <ToolbarButton
              active={editor?.isActive("underline")}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
            >
              {labels.richTextUnderlineLabel}
            </ToolbarButton>
          )}
          {toolbar.heading && (
            <ToolbarButton
              active={editor?.isActive("heading", { level: 2 })}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              {labels.richTextHeading2Label}
            </ToolbarButton>
          )}
          {toolbar.bulletList && (
            <ToolbarButton
              active={editor?.isActive("bulletList")}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              {labels.richTextBulletListLabel}
            </ToolbarButton>
          )}
          {toolbar.orderedList && (
            <ToolbarButton
              active={editor?.isActive("orderedList")}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              {labels.richTextOrderedListLabel}
            </ToolbarButton>
          )}
          {toolbar.blockquote && (
            <ToolbarButton
              active={editor?.isActive("blockquote")}
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            >
              {labels.richTextQuoteLabel}
            </ToolbarButton>
          )}
          {toolbar.codeBlock && (
            <ToolbarButton
              active={editor?.isActive("codeBlock")}
              onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
            >
              {labels.richTextCodeLabel}
            </ToolbarButton>
          )}
          {toolbar.link && (
            <ToolbarButton onClick={promptLink}>{labels.richTextLinkLabel}</ToolbarButton>
          )}
          {toolbar.hr && (
            <ToolbarButton onClick={() => editor?.chain().focus().setHorizontalRule().run()}>
              {labels.richTextHorizontalRuleLabel}
            </ToolbarButton>
          )}
          {toolbar.table && (
            <ToolbarButton
              onClick={() =>
                editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              }
            >
              {labels.richTextTableLabel}
            </ToolbarButton>
          )}
          {toolbar.assetBlock && (
            <ToolbarButton onClick={() => setAssetPickerOpen(true)}>
              {labels.richTextAssetBlockLabel}
            </ToolbarButton>
          )}
          {toolbar.assetInline && (
            <ToolbarButton onClick={() => setAssetInlinePickerOpen(true)}>
              {labels.richTextAssetInlineLabel}
            </ToolbarButton>
          )}
          {toolbar.entryBlock && (
            <ToolbarButton onClick={() => setEntryPickerOpen(true)}>
              {labels.richTextEntryBlockLabel}
            </ToolbarButton>
          )}
          {toolbar.entryInline && (
            <ToolbarButton onClick={() => setEntryInlinePickerOpen(true)}>
              {labels.richTextEntryInlineLabel}
            </ToolbarButton>
          )}
          {toolbar.videoBlock && (
            <ToolbarButton onClick={() => setVideoPickerOpen(true)}>
              {labels.richTextVideoBlockLabel}
            </ToolbarButton>
          )}
        </div>
        {editor ? <EditorContent editor={editor} /> : null}
      </div>

      {assetPickerOpen && (
        <AssetPicker
          title={labels.richTextInsertAssetBlockTitle}
          mediaLabels={mediaLabels}
          labels={labels}
          onClose={() => setAssetPickerOpen(false)}
          onPick={insertAssetBlock}
        />
      )}

      {assetInlinePickerOpen && (
        <AssetPicker
          title={labels.richTextInsertInlineAssetTitle}
          mediaLabels={mediaLabels}
          labels={labels}
          onClose={() => setAssetInlinePickerOpen(false)}
          onPick={insertAssetInline}
        />
      )}

      {videoPickerOpen && (
        <AssetPicker
          title={labels.richTextInsertVideoBlockTitle}
          mediaLabels={mediaLabels}
          labels={labels}
          onClose={() => setVideoPickerOpen(false)}
          onPick={(id, name) => insertVideo(id, name)}
        />
      )}

      {entryPickerOpen && (
        <EntryPicker
          title={labels.richTextInsertEntryBlockTitle}
          labels={labels}
          entryType={entryType}
          setEntryType={setEntryType}
          onClose={() => setEntryPickerOpen(false)}
          onPick={(id) => insertEntryBlock(id, entryType.trim() || "entry")}
        />
      )}

      {entryInlinePickerOpen && (
        <EntryPicker
          title={labels.richTextInsertInlineEntryTitle}
          labels={labels}
          entryType={entryType}
          setEntryType={setEntryType}
          onClose={() => setEntryInlinePickerOpen(false)}
          onPick={(id) => insertEntryInline(id, entryType.trim() || "entry")}
        />
      )}
    </div>
  );
}

type RichTextFieldEditorProps = Readonly<{
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  referenceTarget?: string;
  mediaLabels: MediaFieldLabels;
  labels: RichTextEditorLabels;
  requiredSuffix: string;
  constraints?: Record<string, unknown>;
  onFocus?: () => void;
  collabStatusNote?: string;
}>;

/** Solo TipTap — stable extensions for the lifetime of this mount. */
function RichTextSoloEditor({
  label,
  required,
  value,
  onChange,
  referenceTarget,
  mediaLabels,
  labels,
  requiredSuffix,
  constraints,
  onFocus,
  collabStatusNote,
}: RichTextFieldEditorProps) {
  const lastEmitted = useRef(value);
  const initialDoc = useMemo(() => parseInitialDocument(value), [value]);
  const extensions = useMemo(
    () => buildBaseExtensions(false, labels.richTextPlaceholder),
    [labels.richTextPlaceholder],
  );
  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions,
      content: richTextToTipTapJson(initialDoc),
      onUpdate: ({ editor: ed }) => {
        const doc = tipTapJsonToRichText(ed.getJSON());
        const serialized = serializeRichTextFieldValue(doc);
        lastEmitted.current = serialized;
        onChange(serialized);
      },
    },
    [],
  );

  useEffect(() => {
    if (!editor) return;
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    editor.commands.setContent(richTextToTipTapJson(parseInitialDocument(value)), {
      emitUpdate: false,
    });
  }, [editor, value]);

  return (
    <RichTextEditorChrome
      label={label}
      required={required}
      editor={editor}
      referenceTarget={referenceTarget}
      mediaLabels={mediaLabels}
      labels={labels}
      requiredSuffix={requiredSuffix}
      constraints={constraints}
      onFocus={onFocus}
      collabStatusNote={collabStatusNote}
    />
  );
}

/** Yjs-backed TipTap — mount only after provider.synced; Collaboration extensions come first. */
function RichTextCollabEditor({
  label,
  required,
  value,
  onChange,
  referenceTarget,
  mediaLabels,
  labels,
  requiredSuffix,
  constraints,
  contentDocumentId,
  fieldKey,
  onFocus,
  collabStatusNote,
  binding,
}: RichTextFieldEditorProps & {
  contentDocumentId: string;
  fieldKey: string;
  binding: RichTextCollabBinding;
}) {
  const collabSeededRef = useRef(false);
  const lastEmitted = useRef(value);
  const initialDoc = useMemo(() => parseInitialDocument(value), [value]);
  const collabExt = useMemo(
    () =>
      richTextCollabExtensions({
        ydoc: binding.ydoc,
        provider: binding.provider,
        peerSeed: `${contentDocumentId}:${fieldKey}`,
      }),
    [binding, contentDocumentId, fieldKey],
  );
  const extensions = useMemo(
    () => [
      ...buildBaseExtensions(true, labels.richTextPlaceholder),
      collabExt.collaboration,
      collabExt.collaborationCursor,
    ],
    [collabExt, labels.richTextPlaceholder],
  );
  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions,
      onUpdate: ({ editor: ed }) => {
        const doc = tipTapJsonToRichText(ed.getJSON());
        const serialized = serializeRichTextFieldValue(doc);
        lastEmitted.current = serialized;
        onChange(serialized);
      },
    },
    [],
  );

  useEffect(() => {
    collabSeededRef.current = false;
    if (!editor) return;
    const seedIfEmpty = (synced: boolean) => {
      if (!synced || collabSeededRef.current) return;
      if (!editor.isEmpty) {
        collabSeededRef.current = true;
        return;
      }
      collabSeededRef.current = true;
      editor.commands.setContent(richTextToTipTapJson(initialDoc), { emitUpdate: true });
    };
    binding.provider.on("sync", seedIfEmpty);
    if (binding.provider.synced) seedIfEmpty(true);
    return () => {
      binding.provider.off("sync", seedIfEmpty);
    };
  }, [binding, editor, initialDoc]);

  return (
    <RichTextEditorChrome
      label={label}
      required={required}
      editor={editor}
      referenceTarget={referenceTarget}
      mediaLabels={mediaLabels}
      labels={labels}
      requiredSuffix={requiredSuffix}
      constraints={constraints}
      onFocus={onFocus}
      collabStatusNote={collabStatusNote}
    />
  );
}

export function RichTextTipTapEditor({
  label,
  required,
  value,
  onChange,
  referenceTarget,
  mediaLabels,
  labels,
  requiredSuffix,
  constraints,
  contentDocumentId,
  fieldKey,
  locale = "en-US",
  onFocus,
  collab: collabRequested,
}: Readonly<{
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  referenceTarget?: string;
  mediaLabels: MediaFieldLabels;
  labels: RichTextEditorLabels;
  requiredSuffix: string;
  constraints?: Record<string, unknown>;
  contentDocumentId?: string | null;
  fieldKey?: string;
  locale?: string;
  onFocus?: () => void;
  /** Opt in to live collaboration. Only the visual editor does; an admin form is a single-editor surface. */
  collab?: boolean;
}>) {
  const collabEnabled = shouldEnableCollab({
    collab: collabRequested,
    contentDocumentId,
    fieldKey,
  });
  const collab = useRichTextCollab({
    enabled: collabEnabled,
    contentDocumentId,
    fieldKey: fieldKey ?? "",
    locale,
  });

  const chromeProps = {
    label,
    required,
    value,
    onChange,
    referenceTarget,
    mediaLabels,
    labels,
    requiredSuffix,
    constraints,
    onFocus,
  };

  if (!collabEnabled) {
    return <RichTextSoloEditor {...chromeProps} />;
  }

  if (collab.error) {
    return (
      <RichTextSoloEditor {...chromeProps} collabStatusNote={labels.richTextCollabOfflineNote} />
    );
  }

  if (!collab.ready || !collab.binding) {
    return (
      <div className="flex flex-col gap-2">
        <Label>
          {label}
          {required ? requiredSuffix : ""}
        </Label>
        <div className="rounded-md border border-input bg-muted/20 px-3 py-6 text-sm text-muted-foreground">
          {labels.richTextCollabConnectingLabel}
        </div>
      </div>
    );
  }

  const collabStatusNote = collab.connected
    ? labels.richTextCollabLiveNote
    : labels.richTextCollabSyncingNote;

  return (
    <RichTextCollabEditor
      key={`${contentDocumentId}:${fieldKey}:${collab.binding.provider.roomname}`}
      {...chromeProps}
      contentDocumentId={contentDocumentId as string}
      fieldKey={fieldKey as string}
      binding={collab.binding}
      collabStatusNote={collabStatusNote}
    />
  );
}

function AssetPicker({
  title,
  mediaLabels,
  labels,
  onClose,
  onPick,
}: Readonly<{
  title: string;
  mediaLabels: MediaFieldLabels;
  labels: RichTextEditorLabels;
  onClose: () => void;
  onPick: (documentId: string, altText?: string) => void;
}>) {
  const { execute } = useActions();
  const { get } = useStateStore();
  const uploader = useMemo(
    () => createContentAssetUploader({ execute, getState: get }),
    [execute, get],
  );
  const assets =
    (useStateValue(ADMIN_STATE.content.mediaAssets) as AssetSummary[] | undefined) ?? [];
  useMountAction("loadMediaAssets");

  return (
    <div className="space-y-2 rounded-md border border-input bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{title}</p>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          {labels.richTextCloseLabel}
        </Button>
      </div>
      <input
        type="file"
        accept="image/*,video/*"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          void (async () => {
            const outcome = await uploader.upload(file);
            if (outcome.ok) onPick(outcome.asset.id, outcome.asset.fileName);
          })();
        }}
      />
      <p className="text-xs text-muted-foreground">{mediaLabels.pickExistingLabel}</p>
      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {assets.map((asset) => (
          <button
            key={asset.id}
            type="button"
            className="rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
            onClick={() => onPick(asset.id, asset.fileName)}
          >
            {asset.fileName}
          </button>
        ))}
      </div>
    </div>
  );
}

function EntryPicker({
  title,
  labels,
  entryType,
  setEntryType,
  onClose,
  onPick,
}: Readonly<{
  title: string;
  labels: RichTextEditorLabels;
  entryType: string;
  setEntryType: (value: string) => void;
  onClose: () => void;
  onPick: (documentId: string) => void;
}>) {
  const trimmed = entryType.trim();
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [previousCursors, setPreviousCursors] = useState<Array<string | null>>([]);
  const [entries, setEntries] = useState<ContentAdminEntryDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!trimmed) {
      setEntries([]);
      setNextCursor(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void listContentEntriesPage({
      types: [trimmed],
      ...(query ? { q: query } : {}),
      limit: 20,
      ...(cursor !== null ? { cursor } : {}),
    })
      .then((page) => {
        if (cancelled) return;
        setEntries(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch((cause) => {
        if (cancelled) return;
        setEntries([]);
        setNextCursor(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [trimmed, query, cursor]);

  function applySearch() {
    setCursor(null);
    setPreviousCursors([]);
    setQuery(draftQuery.trim());
  }

  return (
    <div className="space-y-2 rounded-md border border-input bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{title}</p>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          {labels.richTextCloseLabel}
        </Button>
      </div>
      <input
        value={entryType}
        onChange={(event) => setEntryType(event.target.value)}
        placeholder={labels.richTextEntryTypePlaceholder}
        className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
      />
      <div className="flex items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Label htmlFor="entry-picker-search" className="text-xs">
            {labels.richTextEntrySearchLabel}
          </Label>
          <Input
            id="entry-picker-search"
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.target.value)}
            placeholder={labels.richTextEntrySearchPlaceholder}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applySearch();
              }
            }}
          />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={applySearch}>
          {labels.richTextEntrySearchLabel}
        </Button>
      </div>
      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {loading && entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">{labels.richTextEntryLoadingLabel}</p>
        ) : null}
        {!loading && entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {query ? labels.richTextEntryNoMatchesLabel : labels.richTextEntryEmptyLabel}
          </p>
        ) : null}
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className="rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
            onClick={() => onPick(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {previousCursors.length > 0 || nextCursor !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || previousCursors.length === 0}
            onClick={() => {
              const target = previousCursors[previousCursors.length - 1] ?? null;
              setPreviousCursors((stack) => stack.slice(0, -1));
              setCursor(target);
            }}
          >
            {labels.richTextEntryPreviousLabel}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || nextCursor === null}
            onClick={() => {
              if (nextCursor === null) return;
              setPreviousCursors((stack) => [...stack, cursor]);
              setCursor(nextCursor);
            }}
          >
            {labels.richTextEntryNextLabel}
          </Button>
        </div>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
