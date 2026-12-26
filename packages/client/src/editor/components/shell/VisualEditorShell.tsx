import type { Spec } from "@json-render/core";
import { Children } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import type { ComponentCtx } from "../../../core/components/types";
import { collabHumanDisplayName } from "../../collab/collab-display-name";
import {
  useEditorSession,
  useEditorSessionActions,
  useEditorSessionData,
} from "../../hooks/editor-session";
import { useEditorAgentPanel } from "../../hooks/use-editor-agent-panel";
import { useEditorPrefs } from "../../hooks/use-editor-prefs";
import { editorShellLabelsSchema } from "../../schemas/components";
import { AgentPanel } from "../agent/AgentPanel";
import { EditorCanvas } from "../canvas/EditorCanvas";
import { EditorCanvasPreviewBar } from "../canvas/EditorCanvasPreviewBar";
import { LayerTreePanel } from "../layers/LayerTreePanel";
import { ComponentPalette } from "../palette/ComponentPalette";
import { PropsPanel } from "../panel/PropsPanel";
import { CollabPresenceBar } from "./CollabPresenceBar";
import { EditorChromeRail } from "./EditorChromeRail";
import { EditorLayout } from "./EditorLayout";
import { EditorScopeBanner } from "./EditorScopeBanner";
import { SaveBar } from "./SaveBar";

type VisualEditorShellConfig = {
  templateName: string;
  pageContentRef: string | null;
};

function EditorTopChrome() {
  const session = useEditorSession();
  const { layout, setLayout } = useEditorPrefs();
  const { shellLabels: labels } = session;
  const sessionNotice = session.sessionUnavailable ? (
    <Alert className="mx-2 my-2 w-auto">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{labels.sessionUnavailableLabel}</span>
        <Button type="button" size="sm" variant="outline" onClick={session.retrySession}>
          {labels.sessionRetryLabel}
        </Button>
      </AlertDescription>
    </Alert>
  ) : null;

  if (layout.chromeOpen) {
    return (
      <>
        <SaveBar
          dirty={session.dirty}
          status={session.draftStatus}
          canPublish={session.canPublish}
          hasPendingBlock={session.pendingAdd !== null}
          error={session.chromeError}
          success={session.saveSuccess}
          saveConflict={session.saveConflict}
          activityLabel={session.lastActivity}
          labels={labels}
          presence={
            session.collabEnabled ? (
              <CollabPresenceBar
                connected={session.collabConnected}
                unavailable={session.collabUnavailable}
                peers={session.collabPeers}
                selfDisplayName={collabHumanDisplayName()}
                labels={labels}
              />
            ) : null
          }
          onSave={session.handleSave}
          onPublish={session.handlePublish}
          onDiscard={session.handleDiscard}
          onExitEdit={session.exitEditMode}
          onRefreshConflict={session.handleRefreshConflict}
          onCollapse={() => setLayout((current) => ({ ...current, chromeOpen: false }))}
        />
        {sessionNotice}
        <EditorScopeBanner
          templateName={session.templateName}
          pageContentRef={session.pageContentRef}
          labels={labels}
        />
      </>
    );
  }

  return (
    <>
      <EditorChromeRail
        dirty={session.dirty}
        hasError={Boolean(session.chromeError)}
        activityLabel={session.lastActivity}
        saveLabel={session.draftStatus === "published" ? labels.saveChangesLabel : labels.saveLabel}
        labels={labels}
        onExpand={() => setLayout((current) => ({ ...current, chromeOpen: true }))}
        onExitEdit={session.exitEditMode}
        onSave={session.handleSave}
      />
      {sessionNotice}
    </>
  );
}

/** Spec-driven editor chrome — maps json-render slot children to layout zones. */
export function VisualEditorShell({
  props,
  children,
}: ComponentCtx<VisualEditorShellConfig & Record<string, unknown>>) {
  const labels = editorShellLabelsSchema.parse(props);

  const [palette, layers, canvas, panel] = Children.toArray(children);

  return (
    <div className="editor-page flex min-h-0 flex-1 flex-col overflow-hidden">
      <EditorTopChrome />
      <EditorLayout
        shellLabels={labels}
        palette={palette ?? <EditorPaletteSlot />}
        layers={layers ?? <EditorLayerTreeSlot />}
        canvas={canvas ?? <EditorCanvasSlot />}
        panel={panel ?? <EditorPropsPanelSlot />}
        agentPanel={<EditorAgentPanelSlot />}
      />
    </div>
  );
}

VisualEditorShell.displayName = "VisualEditorShell";

export function EditorPaletteSlot() {
  const { registry, shellLabels } = useEditorSessionData();
  const { stageAdd } = useEditorSessionActions();
  return <ComponentPalette registry={registry} labels={shellLabels} onAdd={stageAdd} />;
}

export function EditorLayerTreeSlot() {
  const { shellLabels, previewSpec, storedSpec, selection, pendingAdd } = useEditorSessionData();
  const { isStoredElement, setSelection, handleReorder } = useEditorSessionActions();
  return (
    <LayerTreePanel
      hideHeader
      labels={shellLabels}
      displaySpec={previewSpec}
      structureSpec={storedSpec ?? previewSpec}
      selection={selection}
      pendingElementId={pendingAdd?.tempElementId ?? null}
      isStoredElement={isStoredElement}
      onSelect={setSelection}
      onReorder={handleReorder}
    />
  );
}

export function EditorCanvasSlot() {
  const {
    previewSpec,
    registry,
    actionHandlerFactories,
    storedSpec,
    pendingAdd,
    selection,
    shellLabels,
    canUndo,
    canRedo,
    collabEnabled,
    collabPeers,
    canPreviewAudiences,
    canListSnapshots,
    sessionLoading,
    sessionUnavailable,
    templateName,
    layoutDocumentId,
  } = useEditorSessionData();
  const {
    undo,
    redo,
    setSelection,
    stageAdd,
    handleDelete,
    handleDuplicate,
    reportCollabPointerMove,
  } = useEditorSessionActions();
  const { layout } = useEditorPrefs();
  return (
    // min-w-0 is load-bearing: flex items default to min-width:auto and refuse to
    // shrink below content width, so without it a 768px preset frame blows out
    // narrow windows instead of the column shrinking (content pans inside).
    // Do not remove — it controls how the editor responds to browser resize.
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <EditorCanvasPreviewBar
        labels={shellLabels}
        pageKey={templateName}
        selectedElementId={selection?.elementId ?? null}
        canPreviewAudiences={canPreviewAudiences}
        canListSnapshots={canListSnapshots}
        sessionAvailable={!sessionLoading && !sessionUnavailable}
      />
      <EditorCanvas
        previewSpec={previewSpec}
        registry={registry}
        actionHandlerFactories={actionHandlerFactories ?? []}
        routeKey={`${templateName}:${layoutDocumentId ?? "draft"}`}
        storedSpec={storedSpec}
        pendingElementId={pendingAdd?.tempElementId ?? null}
        pendingComponentType={pendingAdd?.componentType ?? null}
        selection={selection}
        shellLabels={shellLabels}
        canvasPreview={layout.canvasPreview}
        canUndo={canUndo}
        canRedo={canRedo}
        collabPeers={collabEnabled ? collabPeers : []}
        onUndo={undo}
        onRedo={redo}
        onSelect={setSelection}
        onClearSelection={() => setSelection(null)}
        onAdd={stageAdd}
        onDelete={handleDelete}
        onDuplicate={handleDuplicate}
        onCollabPointerMove={collabEnabled ? reportCollabPointerMove : undefined}
      />
    </div>
  );
}

export function EditorPropsPanelSlot() {
  const { selection, storedSpec, pendingAdd, contentDraft, shellLabels } = useEditorSessionData();
  const {
    handleStoredChange,
    patchPendingProps,
    handleSave,
    cancelPendingAdd,
    handleDelete,
    handleDuplicate,
  } = useEditorSessionActions();
  return (
    <PropsPanel
      selection={selection}
      storedSpec={storedSpec}
      pendingAdd={pendingAdd}
      contentDraft={contentDraft}
      shellLabels={shellLabels}
      onChangeSpec={handleStoredChange}
      onPatchPending={patchPendingProps}
      onSavePending={handleSave}
      onCancelPending={cancelPendingAdd}
      onDelete={handleDelete}
      onDuplicate={handleDuplicate}
    />
  );
}

export function EditorAgentPanelSlot() {
  const session = useEditorSession();
  const { reloadLayoutAfterAgentPatch, applyAgentRevertedLayoutSpec } = useEditorSessionActions();
  const { layout, clearAgentChatForLayout } = useEditorPrefs();
  const layoutDocumentId = session.layoutDocumentId;
  const chatClearedAt = layoutDocumentId
    ? (layout.agentChatClearedAt[layoutDocumentId] ?? null)
    : null;

  const agent = useEditorAgentPanel({
    enabled: layout.agentOpen,
    layoutDocumentId,
    contentDocumentId: session.pageContentRef,
    templateName: session.templateName,
    selectedComponentType: session.selection?.componentType ?? null,
    agentTargetField: session.agentTargetField,
    chatClearedAt,
    onClearChat: () => {
      if (layoutDocumentId) clearAgentChatForLayout(layoutDocumentId);
    },
    onLayoutPatched: reloadLayoutAfterAgentPatch,
    // Wire payload is untyped JSON (RevertedLayoutSpec.spec) until resolved — the shape
    // is assumed to be a valid Spec here, same trust boundary as the rest of the agent panel.
    onLayoutReverted: (spec) => applyAgentRevertedLayoutSpec(spec as unknown as Spec),
  });

  const agentInPresence =
    session.collabPeers.some((peer) => peer.peerKind === "agent") ||
    Boolean(session.agentTaskActivity);
  const agentTaskRunning =
    Boolean(session.agentTaskActivity) ||
    Object.values(agent.tasksById).some(
      (task) => task.status === "pending" || task.status === "running",
    );

  return (
    <AgentPanel
      labels={session.shellLabels}
      agents={agent.agents}
      loadingAgents={agent.loadingAgents}
      hasNextAgentsPage={agent.hasNextAgentsPage}
      hasPreviousAgentsPage={agent.hasPreviousAgentsPage}
      onNextAgentsPage={agent.nextAgentsPage}
      onPreviousAgentsPage={agent.previousAgentsPage}
      loadingThread={agent.loadingThread}
      agentId={agent.agentId}
      onAgentIdChange={agent.setAgentId}
      prompt={agent.prompt}
      onPromptChange={agent.setPrompt}
      submitting={agent.submitting}
      error={agent.error}
      thread={agent.thread}
      tasksById={agent.tasksById}
      onSubmit={agent.submitPrompt}
      onApprove={agent.approveTask}
      onReject={agent.rejectTask}
      onUndo={agent.rejectTask}
      layoutDocumentId={layoutDocumentId}
      onRetry={agent.retryFailedTask}
      reviewPending={agent.reviewPending}
      approvalsByTask={agent.approvalsByTask}
      onDecideApproval={agent.decideApproval}
      approvalDeciding={agent.approvalDeciding}
      threadScrollRef={agent.threadScrollRef}
      threadEndRef={agent.threadEndRef}
      onClearChat={agent.clearChat}
      canClearChat={agent.canClearChat}
      templateName={session.templateName}
      selectedComponentType={session.selection?.componentType ?? null}
      richTextTarget={agent.richTextTarget}
      canSubmit={agent.canSubmit}
      collabEnabled={session.collabEnabled}
      collabConnected={session.collabEnabled && session.collabConnected}
      collabError={session.collabError}
      collabUnavailable={session.collabEnabled && session.collabUnavailable}
      agentInPresence={agentInPresence}
      agentTaskRunning={agentTaskRunning}
    />
  );
}
