import type { ContentAdminEntryDto } from "@noname/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import {
  PERMISSIONS,
  sessionCanBrowseFolders,
  sessionHasPermission,
} from "../../../auth/team-users";
import type { ComponentCtx } from "../../../core/components/types";
import { type ContentTypeSummary, listContentTypes } from "../../../documents/content-entries";
import { formatApiError } from "../../../lib/api";
import { navigateApp } from "../../../platform/app-navigation";
import { AdminWriteScope, AdminWriteStateNotice } from "../shared/AdminWriteScope";
import type { FolderAccessState } from "../shared/ScopeCollectionPicker";
import {
  buildContentAdminUrl,
  type ContentAdminLocation,
  type ContentEditorTarget,
  type ContentListFilters,
  parseContentAdminLocation,
  withContentEditor,
  withContentListFilters,
} from "./content-admin-url";
import { ContentEntryEditor } from "./content-entry-editor";
import { ContentEntryList } from "./content-entry-list";
import type { ContentEntryAdminLabels } from "./content-entry-types";

type ContentEntryConfig = {
  locale: string;
};

type ContentEntryAdminInnerProps = ContentEntryConfig & ContentEntryAdminLabels;
type ContentEntryAdminProps = ComponentCtx<ContentEntryAdminInnerProps>;

function readLocation(): ContentAdminLocation {
  return parseContentAdminLocation(window.location.pathname, window.location.search);
}

function editorIdentity(target: ContentEditorTarget | null): string {
  if (!target) return "";
  return target.kind === "new" ? `new:${target.type}` : `entry:${target.type}:${target.id}`;
}

function ContentEntryAdminBody({
  props,
  write,
}: {
  props: ContentEntryAdminInnerProps;
  write: ReturnType<typeof useAdminRouteState>;
}) {
  const labels = props;
  const fallbackLocale = props.locale || "en-US";
  // One session authority: the route state's shared read also supplies the narrower content
  // capabilities, so its retry updates publish/share/folder together (D-046/D-047).
  const session = write.session;
  const canPublish = sessionHasPermission(session, PERMISSIONS.CONTENT_PUBLISH);
  const canManageAccess = sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE);
  const folderAccess: FolderAccessState = session
    ? sessionCanBrowseFolders(session)
      ? "allowed"
      : "denied"
    : write.state === "loading"
      ? "loading"
      : "unavailable";
  const canCreate = write.state === "allowed";

  const [location, setLocation] = useState<ContentAdminLocation>(() => readLocation());
  const locationRef = useRef(location);
  locationRef.current = location;
  const dirtyRef = useRef(false);
  const onDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);

  // History navigation is guarded before the editor unmounts: Cancel restores the editor URL
  // without changing React state, so the unsaved values stay in the mounted editor.
  useEffect(() => {
    const onPopState = () => {
      const current = locationRef.current;
      const next = readLocation();
      if (
        current.editor &&
        dirtyRef.current &&
        editorIdentity(current.editor) !== editorIdentity(next.editor)
      ) {
        if (!window.confirm(labels.unsavedChangesConfirm)) {
          window.history.pushState(null, "", buildContentAdminUrl(current));
          return;
        }
        dirtyRef.current = false;
      }
      setLocation(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [labels.unsavedChangesConfirm]);

  const [types, setTypes] = useState<ContentTypeSummary[]>([]);
  // Labels learned from the folder picker's visited pages only; there is no all-page label walk.
  // Rows whose folder has not been seen fall back to the collection id until the picker loads it.
  const [folderLabels, setFolderLabels] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [hasFolders, setHasFolders] = useState(false);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);
  const metaRequestRef = useRef(0);
  const loadMeta = useCallback(() => {
    const request = ++metaRequestRef.current;
    setMetaLoading(true);
    setMetaError(null);
    void listContentTypes()
      .then((contentTypes) => {
        if (metaRequestRef.current !== request) return;
        setTypes(contentTypes);
      })
      .catch((cause) => {
        if (metaRequestRef.current !== request) return;
        setMetaError(formatApiError(cause));
      })
      .finally(() => {
        if (metaRequestRef.current === request) setMetaLoading(false);
      });
  }, []);

  useEffect(() => {
    loadMeta();
    return () => {
      metaRequestRef.current += 1;
    };
  }, [loadMeta]);

  const rememberFolders = useCallback((entries: readonly ScopeCatalogEntry[]) => {
    if (entries.length > 0) setHasFolders(true);
    setFolderLabels((previous) => {
      let changed = false;
      const next = new Map(previous);
      for (const entry of entries) {
        if (!entry.id) continue;
        const label = entry.label || entry.slug;
        if (next.get(entry.id) !== label) {
          next.set(entry.id, label);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, []);

  const [refreshToken, setRefreshToken] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const navigate = useCallback((next: ContentAdminLocation, options?: { replace?: boolean }) => {
    navigateApp(buildContentAdminUrl(next), options);
  }, []);

  const changeFilters = useCallback(
    (filters: ContentListFilters) => {
      const current = locationRef.current;
      navigate(withContentListFilters(current, filters), { replace: true });
    },
    [navigate],
  );

  const openEntry = useCallback(
    (entry: ContentAdminEntryDto) => {
      setNotice(null);
      navigate(
        withContentEditor(locationRef.current, {
          kind: "entry",
          type: entry.type,
          id: entry.id,
        }),
      );
    },
    [navigate],
  );

  const openNewEntry = useCallback(
    (type: string) => {
      setNotice(null);
      navigate(withContentEditor(locationRef.current, { kind: "new", type }));
    },
    [navigate],
  );

  const closeEditor = useCallback(() => {
    dirtyRef.current = false;
    navigate(withContentEditor(locationRef.current, null), { replace: true });
  }, [navigate]);

  const changeLocale = useCallback(
    (nextLocale: string) => {
      const current = locationRef.current;
      if (!current.editor) return;
      const editor: ContentEditorTarget = { ...current.editor, locale: nextLocale };
      navigate(withContentEditor(current, editor), { replace: true });
    },
    [navigate],
  );

  const entryCreated = useCallback(
    (type: string, id: string) => {
      const current = locationRef.current;
      const editor: ContentEditorTarget = {
        kind: "entry",
        type,
        id,
        ...(current.editor?.locale ? { locale: current.editor.locale } : {}),
      };
      navigate(withContentEditor(current, editor), { replace: true });
    },
    [navigate],
  );

  const saved = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  const deleted = useCallback(() => {
    setNotice(labels.entryDeletedMessage);
    setRefreshToken((token) => token + 1);
    closeEditor();
  }, [closeEditor, labels.entryDeletedMessage]);

  const activeEditor = location.editor;
  const backHref = useMemo(
    () => buildContentAdminUrl(withContentEditor(location, null)),
    [location],
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!activeEditor && write.state !== "allowed" ? (
        <AdminWriteStateNotice state={write.state} onRetry={write.retry} />
      ) : null}
      <ContentEntryList
        location={location}
        hidden={activeEditor !== null}
        types={types}
        folderLabels={folderLabels}
        hasFolders={hasFolders}
        onFoldersLoaded={rememberFolders}
        folderAccess={folderAccess}
        labels={labels}
        canCreate={canCreate}
        metaLoading={metaLoading}
        metaError={metaError}
        onRetryMeta={loadMeta}
        refreshToken={refreshToken}
        notice={activeEditor ? null : notice}
        onChangeFilters={changeFilters}
        onOpenEntry={openEntry}
        onNewEntry={openNewEntry}
      />

      {activeEditor ? (
        <AdminWriteScope state={write.state} onRetry={write.retry}>
          <ContentEntryEditor
            target={activeEditor}
            labels={labels}
            fallbackLocale={fallbackLocale}
            canPublish={canPublish}
            canManageAccess={canManageAccess}
            folderAccess={folderAccess}
            backHref={backHref}
            onBack={closeEditor}
            onLocaleChange={changeLocale}
            onCreated={(id) => entryCreated(activeEditor.type, id)}
            onSaved={saved}
            onDeleted={deleted}
            onDirtyChange={onDirtyChange}
          />
        </AdminWriteScope>
      ) : null}
    </div>
  );
}

/**
 * The page may open whenever the projection included it; the write scope only narrows the editing
 * surface (ADMIN-ACCESS §5.1). The list stays readable and filterable while the editor surfaces the
 * shared write notice.
 */
export function ContentEntryAdmin(props: ContentEntryAdminProps) {
  const write = useAdminRouteState("content");
  return <ContentEntryAdminBody props={props.props} write={write} />;
}
