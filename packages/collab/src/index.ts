/**
 * @noname/collab — the one owner of the layout-spec ⇄ Automerge protocol (D6).
 *
 * Both runtimes depend on this package (client → collab ← server); neither runtime depends on the
 * other. `./spec-equal` is a separate entry so the editor's dirty checks can share the equality rule
 * without pulling Automerge into their bundle graph.
 *
 * The barrel is deliberately the four operations the two runtimes actually call. The protocol's
 * primitives (`detect*`, `reorder*`, `applySpecTreeDiffToDraft`, `pushLocalSpecChange`) stay
 * module-exported and unit-tested in `automerge-spec.test.ts`, but they are not package API: no
 * consumer imports them, and exposing them would invite a second caller to depend on internals.
 */
export {
  type AutomergeSpecDoc,
  applyLocalSpecToDraft,
  automergeDocToSpec,
  specToAutomergeDoc,
} from "./automerge-spec";
