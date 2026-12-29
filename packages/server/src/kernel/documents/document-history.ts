import type { WriteAudit } from "@noname/auth";

/**
 * History is mandatory even when a system/background writer has no request audit. User/agent
 * writers should pass their real attribution; this fallback names the system instead of dropping
 * the record.
 */
export function documentHistoryAudit(audit: WriteAudit | undefined): WriteAudit {
  return audit ?? { actorType: "service", actorId: "system" };
}
