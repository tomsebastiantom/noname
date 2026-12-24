/**
 * Copy and targets for the `/admin/agents/create` composer (`AgentCreateComposer`).
 *
 * Derived from the catalog schema so the component, the layout seed and the prop schema cannot
 * drift on a label name or type; the seed is the source of the copy itself.
 */
export type AgentCreateComposerLabels =
  import("@noname/catalog").AdminComponentProps<"AgentCreateComposer">;
