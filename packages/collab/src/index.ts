/**
 * @noname/collab — the one owner of the layout-spec ⇄ Automerge protocol (D6).
 *
 * Both runtimes depend on this package (client → collab ← server); neither runtime depends on the
 * other. `./spec-equal` is a separate entry so the editor's dirty checks can share the equality rule
 * without pulling Automerge into their bundle graph.
 */
export {
  type AutomergeSpecDoc,
  applyAutomergeSyncMessage,
  applyLocalSpecToDraft,
  applySpecTreeDiffToDraft,
  automergeDocToSpec,
  detectCrossParentReparent,
  detectSingleParentChildrenReorder,
  initialAutomergeSyncMessage,
  pushLocalSpec,
  pushLocalSpecChange,
  reorderChildrenListOps,
  reparentChildrenListOps,
  safePushLocalSpecChange,
  specToAutomergeDoc,
} from "./automerge-spec";
