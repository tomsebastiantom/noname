// @vitest-environment happy-dom
import type { Spec } from "@json-render/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  layoutDraft: {} as Record<string, unknown>,
  collab: {} as Record<string, unknown>,
  persistence: {} as Record<string, unknown>,
  useLayoutCollab: vi.fn(),
  useDocumentActivity: vi.fn(),
  useEditorSessionData: vi.fn(),
  labels: {},
}));

vi.mock("./use-editor-shell-config", () => ({
  useEditorShellConfig: () => ({
    shellLabels: hoisted.labels,
    shellLabelsMissing: false,
    shellLabelsLoading: false,
    mergedShellSpec: null,
    labelsMissingMessage: "",
  }),
}));
vi.mock("./use-layout-draft", () => ({ useLayoutDraft: () => hoisted.layoutDraft }));
vi.mock("./use-content-draft", () => ({
  useContentDraft: () => ({
    values: {},
    dirty: false,
    loadError: null,
    parsed: null,
    saveContent: vi.fn(),
    publishContent: vi.fn(),
    discardContent: vi.fn(),
    restoreValues: vi.fn(),
    updateField: vi.fn(),
    schema: null,
    loading: false,
  }),
}));
vi.mock("./use-element-mutations", () => ({
  useElementMutations: () => ({
    commitPendingToSpec: vi.fn(),
    cancelPendingAdd: vi.fn(),
    stageAdd: vi.fn(),
    handleStoredChange: vi.fn(),
    patchPendingProps: vi.fn(),
    handleDelete: vi.fn(),
    handleDuplicate: vi.fn(),
    handleReorder: vi.fn(),
    isStoredElement: vi.fn(),
  }),
}));
vi.mock("./use-editor-history", () => ({
  useEditorHistory: () => ({
    canUndo: false,
    canRedo: false,
    undo: vi.fn(),
    redo: vi.fn(),
    recordBeforeChange: vi.fn(),
    recordBeforeFieldChange: vi.fn(),
    clearHistory: vi.fn(),
  }),
}));
vi.mock("./use-editor-persistence", () => ({
  useEditorPersistence: () => hoisted.persistence,
}));
vi.mock("./use-editor-session-data", () => ({
  useEditorSessionData: hoisted.useEditorSessionData,
}));
vi.mock("./use-document-activity", () => ({ useDocumentActivity: hoisted.useDocumentActivity }));
vi.mock("../collab/use-layout-collab", () => ({ useLayoutCollab: hoisted.useLayoutCollab }));
vi.mock("../activate-editor-devtools", () => ({
  activateEditorDevtools: vi.fn(),
  releaseEditorDevtools: vi.fn(),
}));

import { useEditPageOrchestration } from "./use-edit-page-orchestration";

const DISPLAY_SPEC: Spec = { root: "main", elements: {} };

function Harness() {
  useEditPageOrchestration({
    displaySpec: DISPLAY_SPEC,
    templateName: "home",
    pageContentRef: null,
    registry: {} as never,
    onReload: () => {},
  });
  return null;
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.layoutDraft = {
    draft: {
      layoutId: "layout-1",
      templateName: "home",
      segment: "default",
      contentRef: null,
      status: "published",
      storedSpec: DISPLAY_SPEC,
      updatedAt: "2026-12-26T02:00:06.000Z",
    },
    storedSpec: DISPLAY_SPEC,
    loadError: null,
    loadErrorCode: null,
    loading: false,
    dirty: false,
    canPublish: false,
    canEditLayout: false,
    canPreviewAudiences: false,
    canListSnapshots: false,
    sessionLoading: false,
    sessionUnavailable: false,
    retrySession: vi.fn(),
    updateStoredSpec: vi.fn(),
    saveDraft: vi.fn(),
    publishDraft: vi.fn(),
    discardChanges: vi.fn(),
    reloadFromServer: vi.fn(),
  };
  hoisted.collab = {
    connected: false,
    error: "Forbidden",
    unavailable: true,
    peers: [],
    agentTaskActivity: null,
    applyLocalSpec: vi.fn(),
    updatePresence: vi.fn(),
  };
  hoisted.persistence = {
    saveError: null,
    saveConflict: false,
    saveSuccess: null,
    setSaveSuccess: vi.fn(),
    activityRefreshKey: 0,
    handleSave: vi.fn(),
    handlePublish: vi.fn(),
    handleDiscard: vi.fn(),
    handleRefreshConflict: vi.fn(),
  };
  hoisted.useLayoutCollab.mockReturnValue(hoisted.collab);
  hoisted.useDocumentActivity.mockReturnValue(null);
  hoisted.useEditorSessionData.mockReturnValue({
    sessionData: {},
    sessionActions: {},
    editorActionHandlers: {},
    editorShellStore: {},
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("editor optional chrome and gated document history", () => {
  it("does not turn a 403 collaboration refusal into chrome, and skips document ops without edit permission", async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await flush();

    expect(hoisted.useLayoutCollab).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
    expect(hoisted.useDocumentActivity).toHaveBeenCalledWith("layout-1", hoisted.labels, 0, {
      enabled: false,
    });
    const sessionProps = hoisted.useEditorSessionData.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect(sessionProps.chromeError).toBeNull();
    expect(sessionProps.layoutCollab).toBe(hoisted.collab);
  });
});
