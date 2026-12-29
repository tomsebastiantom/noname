import type { WriteAudit } from "@noname/auth";
import type { DocumentOpWrite } from "./ports/document-op-log";
import type { DocumentOpEvent } from "./document-op-payload";

/**
 * History is mandatory even when a system/background writer has no request audit. User/agent
 * writers should pass their real attribution; this fallback names the system instead of dropping
 * the record.
 */
export function documentHistoryAudit(audit: WriteAudit | undefined): WriteAudit {
  return audit ?? { actorType: "service", actorId: "system" };
}

type DocumentLifecycleAction = Extract<DocumentOpEvent, { opType: "lifecycle" }>["action"];

/** The history write shared by document lifecycle commands (archive, unarchive, publish, delete). */
export function documentLifecycleOp(
  action: DocumentLifecycleAction,
  audit: WriteAudit | undefined,
): DocumentOpWrite {
  return {
    operation: action,
    audit: documentHistoryAudit(audit),
    payload: { opType: "lifecycle", action } satisfies DocumentOpEvent,
  };
}
