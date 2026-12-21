/**
 * Machine-readable start blockers shared by the agent actions and the admin surfaces.
 *
 * The layout supplies the sentence for each code; the server's own `cannot` reason is carried separately in
 * `serverReason` instead of being paraphrased. This type lives outside `admin/` so core actions can use it without
 * pulling the admin module into the storefront's static graph.
 */
export type AgentStartBlockCode =
  | "none"
  | "loading"
  | "authority_error"
  | "registry_error"
  | "registry_forbidden"
  | "no_agent"
  | "not_owned"
  | "no_authority"
  | "no_proposal"
  | "server_reason";
