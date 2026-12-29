import type { Spec } from "@json-render/core";
import type { ComponentRegistry } from "@json-render/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearSession } from "../../auth/session";
import { appLocationHref, getAppLocation } from "../../platform/app-navigation";
import { appHref, withAppQuery } from "../../platform/app-url-state";
import { activateEditorDevtools, releaseEditorDevtools } from "../activate-editor-devtools";
import { useLayoutCollab } from "../collab/use-layout-collab";
import {
  mergeContentDraftIntoPreview,
  mergePendingAddIntoPreview,
  mergeStoredEditsIntoPreview,
} from "../lib/spec-utils";
import type { EditSelection, PendingBlockAdd } from "../lib/types";
import { useContentDraft } from "./use-content-draft";
import { useDocumentActivity } from "./use-document-activity";
import { useEditorHistory } from "./use-editor-history";
import { useEditorPersistence } from "./use-editor-persistence";
import { useEditorSessionData } from "./use-editor-session-data";
import { useEditorShellConfig } from "./use-editor-shell-config";
import { useElementMutations } from "./use-element-mutations";
import { useLayoutDraft } from "./use-layout-draft";

export function useEditPageOrchestration({
  displaySpec,
  templateName,
  pageContentRef,
  registry,
  onReload,
  shellSpec: shellSpecFromEdge,
}: Readonly<{
  displaySpec: Spec;
  templateName: string;
  pageContentRef: string | null;
  registry: ComponentRegistry;
  onReload: () => void;
  /** Edge-composed visual_editor shell — preferred over client layout fetch. */
  shellSpec?: Spec | null;
}>) {
  const {
    shellLabels,
    shellLabelsMissing,
    shellLabelsLoading,
    mergedShellSpec,
    labelsMissingMessage,
  } = useEditorShellConfig({ shellSpecFromEdge, templateName, pageContentRef });

  const {
    draft,
    storedSpec,
    loadError,
    loadErrorCode,
    loading,
    dirty: layoutDirty,
    canPublish,
    canEditLayout,
    canPreviewAudiences,
    canListSnapshots,
    sessionLoading,
    sessionUnavailable,
    retrySession,
    updateStoredSpec,
    saveDraft,
    publishDraft,
    discardChanges,
    reloadFromServer,
  } = useLayoutDraft(templateName, displaySpec, "default", shellLabels);

  const contentDraft = useContentDraft(pageContentRef, undefined, shellLabels);
  const [pendingAdd, setPendingAdd] = useState<PendingBlockAdd | null>(null);
  const [selection, setSelection] = useState<EditSelection | null>(null);
  const dirty = layoutDirty || contentDraft.dirty || pendingAdd !== null;

  useEffect(() => {
    activateEditorDevtools();
    return () => releaseEditorDevtools();
  }, []);

  useEffect(() => {
    // The code, not the wording: a message is not a contract (CON-04).
    if (loadErrorCode !== "UNAUTHORIZED") return;
    clearSession();
    window.location.href = appHref("/login", {
      redirect: appLocationHref(getAppLocation()),
    });
  }, [loadErrorCode]);

  const previewSpec = useMemo(() => {
    if (!storedSpec) return displaySpec;
    let next = mergeStoredEditsIntoPreview(displaySpec, storedSpec);
    next = mergeContentDraftIntoPreview(next, storedSpec, contentDraft.values);
    next = mergePendingAddIntoPreview(next, storedSpec, pendingAdd, contentDraft.values);
    return next;
  }, [displaySpec, storedSpec, contentDraft.values, pendingAdd]);

  const storedSpecRef = useRef(storedSpec);
  storedSpecRef.current = storedSpec;
  const contentValuesRef = useRef(contentDraft.values);
  contentValuesRef.current = contentDraft.values;
  const pendingAddRef = useRef(pendingAdd);
  pendingAddRef.current = pendingAdd;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  // Stable snapshot closures (refs only) so history methods keep identity across
  // keystrokes — this is what lets memoized palette/layer rows bail out.
  const getSnapshot = useCallback(
    () => ({
      storedSpec: storedSpecRef.current,
      contentValues: { ...contentValuesRef.current },
      pendingAdd: pendingAddRef.current,
      selection: selectionRef.current,
    }),
    [],
  );
  const { restoreValues } = contentDraft;

  // Stable forwarder: persistence owns setSaveSuccess but is created after mutations.
  const saveSuccessRef = useRef<(value: string | null) => void>(() => {});
  const setSaveSuccess = useCallback((value: string | null) => saveSuccessRef.current(value), []);

  const applySnapshot = useCallback(
    (snapshot: {
      storedSpec: Spec | null;
      contentValues: Record<string, string>;
      pendingAdd: PendingBlockAdd | null;
      selection: EditSelection | null;
    }) => {
      if (snapshot.storedSpec) {
        updateStoredSpec(snapshot.storedSpec);
      }
      restoreValues(snapshot.contentValues);
      setPendingAdd(snapshot.pendingAdd);
      setSelection(snapshot.selection);
      setSaveSuccess(null);
    },
    [updateStoredSpec, restoreValues, setSaveSuccess],
  );

  const history = useEditorHistory({ getSnapshot, applySnapshot });

  // Stable facade: useEditorHistory methods are individually stable, but the
  // returned object literal is new each render — which would bust memoization
  // downstream (palette rows, layer rows).
  const { recordBeforeChange, recordBeforeFieldChange, clearHistory } = history;
  const stableHistory = useMemo(
    () => ({ recordBeforeChange, recordBeforeFieldChange, clearHistory }),
    [recordBeforeChange, recordBeforeFieldChange, clearHistory],
  );

  const collabEnabled = !loading && canEditLayout && Boolean(draft?.layoutId && storedSpec);
  const collabRef = useRef<{ applyLocalSpec: (spec: Spec) => void } | null>(null);
  const applyLocalSpec = useCallback((spec: Spec) => collabRef.current?.applyLocalSpec(spec), []);

  const collabEnabledRef = useRef(collabEnabled);
  collabEnabledRef.current = collabEnabled;

  const mutations = useElementMutations({
    storedSpecRef,
    pendingAddRef,
    updateStoredSpec,
    history: stableHistory,
    collabEnabledRef,
    applyLocalSpec,
    pendingAdd,
    setPendingAdd,
    selection,
    setSelection,
    setSaveSuccess,
  });

  const layoutCollab = useLayoutCollab({
    enabled: collabEnabled,
    layoutDocumentId: draft?.layoutId ?? null,
    initialSpec: storedSpec,
    onRemoteSpec: updateStoredSpec,
  });
  collabRef.current = layoutCollab;
  const { connected: collabConnected, updatePresence: updateCollabPresence } = layoutCollab;

  useEffect(() => {
    if (!collabEnabled || !collabConnected) return;
    updateCollabPresence({ selectedElementId: selection?.elementId ?? null });
  }, [collabEnabled, collabConnected, updateCollabPresence, selection?.elementId]);

  const reportCollabPointerMove = useCallback(
    (cursorX: number | null, cursorY: number | null) => {
      if (!collabEnabled || !collabConnected) return;
      updateCollabPresence({
        selectedElementId: selectionRef.current?.elementId ?? null,
        cursorX,
        cursorY,
      });
    },
    [collabEnabled, collabConnected, updateCollabPresence],
  );

  const reloadLayoutAfterAgentPatch = useCallback(async () => {
    const delaysMs = [0, 400, 1_200];
    for (const delayMs of delaysMs) {
      if (delayMs > 0) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, delayMs);
        });
      }
      const spec = await reloadFromServer();
      if (spec && collabEnabled) {
        layoutCollab.applyLocalSpec(spec);
      }
    }
  }, [reloadFromServer, collabEnabled, layoutCollab]);

  const applyAgentRevertedLayoutSpec = useCallback(
    (spec: Spec) => {
      updateStoredSpec(spec);
      if (collabEnabled) {
        layoutCollab.applyLocalSpec(spec);
      }
      setSaveSuccess(null);
    },
    [updateStoredSpec, collabEnabled, layoutCollab, setSaveSuccess],
  );

  const commitRef = useRef<() => Spec | null>(() => null);
  commitRef.current = mutations.commitPendingToSpec;

  const persistence = useEditorPersistence({
    contentDraft,
    commitRef,
    pendingAddRef,
    storedSpec,
    layoutDirty,
    saveDraft,
    publishDraft,
    discardChanges,
    cancelPendingAdd: mutations.cancelPendingAdd,
    pageContentRef,
    shellLabels,
    history: stableHistory,
    onReload,
  });
  saveSuccessRef.current = persistence.setSaveSuccess;

  const lastActivity = useDocumentActivity(
    draft?.layoutId,
    shellLabels,
    persistence.activityRefreshKey,
    {
      enabled: !loading && canEditLayout && Boolean(shellLabels),
    },
  );

  const { sessionData, sessionActions, editorActionHandlers, editorShellStore } =
    useEditorSessionData({
      templateName,
      pageContentRef,
      registry,
      shellLabels,
      previewSpec,
      storedSpec,
      selection,
      setSelection,
      pendingAdd,
      contentDraft,
      dirty,
      draftStatus: draft?.status ?? null,
      canPublish,
      canPreviewAudiences,
      canListSnapshots,
      sessionLoading,
      sessionUnavailable,
      retrySession,
      // Collaboration is optional chrome: an unavailable ticket is not a save/load failure.
      chromeError: persistence.saveError ?? loadError ?? contentDraft.loadError,
      saveSuccess: persistence.saveSuccess,
      saveConflict: persistence.saveConflict,
      lastActivity,
      history,
      collabEnabled,
      layoutCollab,
      layoutDocumentId: draft?.layoutId ?? null,
      stageAdd: mutations.stageAdd,
      handleStoredChange: mutations.handleStoredChange,
      patchPendingProps: mutations.patchPendingProps,
      handleSave: persistence.handleSave,
      handlePublish: persistence.handlePublish,
      handleDiscard: persistence.handleDiscard,
      handleRefreshConflict: persistence.handleRefreshConflict,
      cancelPendingAdd: mutations.cancelPendingAdd,
      handleDelete: mutations.handleDelete,
      handleDuplicate: mutations.handleDuplicate,
      handleReorder: mutations.handleReorder,
      isStoredElement: mutations.isStoredElement,
      reportCollabPointerMove,
      reloadLayoutAfterAgentPatch,
      applyAgentRevertedLayoutSpec,
      exitEditMode: useCallback(() => {
        const target = withAppQuery(getAppLocation(), { edit: null });
        window.location.replace(appLocationHref(target));
      }, []),
    });

  return {
    editorShellStore,
    sessionData,
    sessionActions,
    editorActionHandlers,
    mergedShellSpec,
    labelsMissingMessage,
    shellLabelsLoading,
    shellLabelsMissing,
    layoutLoading: loading,
    storedSpec,
  };
}
