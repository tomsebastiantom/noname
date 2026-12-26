import { type AgentActorDto, agentActorLabel } from "@noname/contracts";

/**
 * One rendering rule for "who last changed this, and when" across admin surfaces.
 *
 * The actor label comes from the shared contract rule (display name, then email, then neutral copy —
 * never the stable id), and the time is formatted in the viewer's locale. A missing actor or time is
 * omitted rather than rendered as a placeholder; an unreadable timestamp is shown as stored.
 */
export function AuditStamp({
  actor,
  at,
  unknownUserLabel,
}: {
  actor: AgentActorDto | null | undefined;
  at: string | null | undefined;
  unknownUserLabel: string;
}) {
  const when = at ? new Date(at) : null;
  const time = when ? (Number.isNaN(when.getTime()) ? at : when.toLocaleString()) : "";
  const label = actor ? agentActorLabel(actor, unknownUserLabel) : "";
  return <>{[label, time].filter(Boolean).join(" · ")}</>;
}
