import type { AgentApprovalItemDto, AgentApprovalRequestDto } from "@noname/contracts";

/** The two effect classes the RFC allows an approval request to carry (legacy proposal rows are history only). */
export type GuardedEffect = "external_effect" | "live_write";

export function isGuardedEffect(effect: string): effect is GuardedEffect {
  return effect === "external_effect" || effect === "live_write";
}

/**
 * The requests the effect-approval surface may show, reduced to the guarded calls they contain.
 *
 * Migrated legacy proposal approvals (effect `legacy`, or an old generate*Draft tool) are history in the request
 * table, not effects a person can approve in the new UI. Filtering by the item's server-declared effect and then
 * dropping empty requests keeps those rows out of the consent surface without inventing a client-side tool list.
 */
export function guardedApprovalRequests(
  requests: readonly AgentApprovalRequestDto[],
): AgentApprovalRequestDto[] {
  return requests
    .map((request) => ({
      ...request,
      items: request.items.filter((item) => isGuardedEffect(item.effect)),
    }))
    .filter((request) => request.items.length > 0);
}

/** A request is open while the server still accepts decisions for it. */
export function isOpenApprovalRequest(request: Pick<AgentApprovalRequestDto, "status">): boolean {
  return request.status === "pending" || request.status === "partially_decided";
}

export function pendingApprovalItems(
  request: Pick<AgentApprovalRequestDto, "items">,
): AgentApprovalItemDto[] {
  return request.items.filter((item) => item.decision === "pending");
}

const TARGET_KEYS = [
  "target",
  "templateName",
  "contentType",
  "integrationId",
  "documentId",
  "layoutId",
  "path",
  "title",
  "locale",
  "key",
  "providerConfigKey",
  "connectionId",
  "fieldKey",
] as const;

/**
 * The human-readable target of a guarded call, read from the server's bounded args preview.
 *
 * The preview is already redacted and bounded by the server; this only picks the one identifier a reviewer needs
 * to recognise the call. It never decides authority or eligibility.
 */
export function approvalItemTarget(argsPreview: Record<string, unknown>): string | null {
  for (const key of TARGET_KEYS) {
    const value = argsPreview[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
  }
  return null;
}

/** The complete bounded preview, pretty-printed for the item's expanded argument block. */
export function approvalItemArgsText(argsPreview: Record<string, unknown>): string {
  try {
    return JSON.stringify(argsPreview, null, 2) ?? "{}";
  } catch {
    return String(argsPreview);
  }
}

/** Shorten a server id for the card header while keeping the full value available as a title. */
export function shortRequestId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}
