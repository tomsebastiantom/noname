import type { ContentAdminEntryDto } from "@noname/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AdminWriteScope, AdminWriteStateNotice } from "../shared/AdminWriteScope";
import { useAdminRouteState, useAdminSession } from "../../../auth/admin-access";
import { fetchAllScopeCollections } from "../../../auth/document-scope";
import { PERMISSIONS, sessionHasPermission } from "../../../auth/team-users";
import type { FolderCatalogEntry } from "../../../data/folder-tree";
import type { ComponentCtx } from "../../../core/components/types";
import {
  type ContentTypeSummary,
  listContentTypes,
} from "../../../documents/content-entries";
import { formatApiError } from "../../../lib/api";
import { navigateApp } from "../../../platform/app-navigation";
import {
  buildContentAdminUrl,
  parseContentAdminLocation,
  type ContentAdminLocation,
  type ContentEditorTarget,
  type ContentListFilters,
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
  return target.kind === "new"
    ? `new:${target.type}`
    : `entry:${target.type}:${target.id}`;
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
  const { session } = useAdminSession();
  const canPublish = sessionHasPermission(session, PERMISSIONS.CONTENT_PUBLISH);
  const canManageAccess = sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE);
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
  const [folders, setFolders] = useState<FolderCatalogEntry[]>([]);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaNonce, setMetaNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setMetaLoading(true);
    setMetaError(null);
    void Promise.all([
      listContentTypes(),
      fetchAllScopeCollections().catch(() => []),
    ])
      .then(([contentTypes, folderRows]) => {
        if (cancelled) return;
        setTypes(contentTypes);
        setFolders(
          folderRows.flatMap((entry) =>
            entry.id
              ? [
                  {
                    id: entry.id,
                    slug: entry.slug,
                    label: entry.label,
                    parentId: entry.parentId ?? null,
                  },
                ]
              : [],
          ),
        );
      })
      .catch((cause) => {
        if (cancelled) return;
        setMetaError(formatApiError(cause));
      })
      .finally(() => {
        if (!cancelled) setMetaLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [metaNonce]);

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
        folders={folders}
        labels={labels}
        canCreate={canCreate}
        metaLoading={metaLoading}
        metaError={metaError}
        onRetryMeta={() => setMetaNonce((nonce) => nonce + 1)}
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
