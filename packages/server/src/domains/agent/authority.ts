import { hasPermission, isPermissionKey, PERMISSIONS, type PermissionName } from "@noname/auth";
import { agentCatalogueEntry, agentToolEffect } from "@noname/contracts";
import { firstSliceCapabilityNamesForToolIds } from "./capabilities/first-slice";
import { isRegisteredAgentToolId } from "./tool-definitions/registry";
import { isToolDenied } from "./tool-guards";

/**
 * AR-AA1: the ONE authority-ceiling resolver (RFC I1/I2).
 *
 * `runCeiling = actor permissions ∩ agent catalogue ∩ channel/exposure ∩ parent/workflow grant ∩
 * runtime policy`. Both the tools offered to the model and dispatch use the same resolved set:
 * the native executor hands the loop only these tools, so the loop's "unknown tool" refusal is
 * the dispatch half. Approval decisions never enter this function and never write run authority:
 * a reviewer can gate an already-authorized effect, never widen what the starter may do.
 *
 * Legacy (converted) tools and capability-seam tools are both in the ceiling. A capability-backed
 * tool additionally requires its snapshot membership when the run carries one; a legacy tool is
 * checked by its declared human permission and its handler's own resource authorization.
 */
export interface ActorPermissionGrant {
  permissions: readonly string[];
  verticalPermissions?: readonly string[];
}

/**
 * The permission each tool's human route requires. A mapped permission is checked against the
 * actor's real grant (kernel and vertical vocabularies kept apart). `null` means the tool carries
 * no separate permission (only its static guard applies); unknown tools are denied by effect.
 */
export const AGENT_TOOL_PERMISSIONS: Record<string, PermissionName | null> = {
  readAnalytics: PERMISSIONS.ANALYTICS_VIEW,
  readDocument: PERMISSIONS.STOREFRONT_VIEW,
  listFolderDocuments: PERMISSIONS.STOREFRONT_VIEW,
  readContentInventory: PERMISSIONS.CONTENT_DRAFT_WRITE,
  readActivityTypes: PERMISSIONS.TENANT_MANAGE,
  readReportDataset: PERMISSIONS.REPORTS_READ,
  readOrders: "commerce:orders_view" as PermissionName,
  readDeliveries: PERMISSIONS.ANALYTICS_VIEW,
  readReplaySessions: PERMISSIONS.SESSION_REPLAY,
  readFeatureFlags: PERMISSIONS.ANALYTICS_VIEW,
  readExternalSite: PERMISSIONS.INTEGRATIONS_MANAGE,
  generateLayoutDraft: PERMISSIONS.LAYOUT_DRAFT_WRITE,
  generateContentDraft: PERMISSIONS.CONTENT_DRAFT_WRITE,
  generateTranslatedContentDraft: PERMISSIONS.CONTENT_DRAFT_WRITE,
  generateStateMachineDraft: PERMISSIONS.RUNTIME_DEFINE,
  generateAudienceDraft: PERMISSIONS.TENANT_MANAGE,
  generateTemplateDraft: PERMISSIONS.CONTENT_DRAFT_WRITE,
  generateRedirectMapDraft: PERMISSIONS.CONTENT_DRAFT_WRITE,
  nango_trigger: PERMISSIONS.INTEGRATIONS_MANAGE,
  patchLayoutDraft: PERMISSIONS.LAYOUT_DRAFT_WRITE,
  updateDraftField: PERMISSIONS.CONTENT_DRAFT_WRITE,
  publish: null,
};

export function agentToolPermission(tool: string): PermissionName | null {
  return AGENT_TOOL_PERMISSIONS[tool] ?? null;
}

/** Does a grant hold a permission? Kernel and vertical vocabularies stay apart. */
export function grantHoldsPermission(
  grant: ActorPermissionGrant | null | undefined,
  permission: PermissionName,
): boolean {
  if (!grant) return false;
  if (isPermissionKey(permission)) {
    return hasPermission(grant.permissions.filter(isPermissionKey), permission);
  }
  return (grant.verticalPermissions ?? []).some((granted) => granted === permission);
}

export interface ResolveRunAuthorityInput {
  /** Catalogue type; null means an untyped/legacy run (registration allowlist is the ceiling). */
  agentType: string | null;
  /** The registration/task allowlist; the ceiling it is intersected with is `catalogueTools`. */
  allowedTools: readonly string[];
  /** Explicit catalogue ceiling. Omitted resolves from `agentType` (unknown type → empty). */
  catalogueTools?: readonly string[] | null;
  actor: ActorPermissionGrant | null | undefined;
  /** Agent tool calls are only offered on the internal channel. */
  channel?: "internal" | "mcp" | "http";
  /** The parent/workflow delegation grant, when this run was delegated (intersection, never addition). */
  parentGrant?: ActorPermissionGrant | null;
  /** The run's stored capability snapshot; capability tools outside it are not offered. */
  grantedCapabilities?: readonly string[] | null;
  /** Runtime-policy admission (model/budget/quota). False means no tool may run. */
  runtimeAllowed?: boolean;
}

export interface ResolvedRunAuthority {
  /** Ordered, deduplicated tool ids inside the ceiling — used for both offer and dispatch. */
  allowedTools: string[];
  /** Tool → the human permission that had to hold for it (null when the tool declares none). */
  toolPermissions: Record<string, PermissionName | null>;
  /** Tools considered but refused, with the reason (for the authority summary and tests). */
  refused: Array<{ tool: string; reason: string }>;
}

export function resolveRunAuthority(input: ResolveRunAuthorityInput): ResolvedRunAuthority {
  const refused: Array<{ tool: string; reason: string }> = [];
  if (input.runtimeAllowed === false) {
    return {
      allowedTools: [],
      toolPermissions: {},
      refused: [{ tool: "*", reason: "runtime_policy" }],
    };
  }
  if ((input.channel ?? "internal") !== "internal") {
    return {
      allowedTools: [],
      toolPermissions: {},
      refused: [{ tool: "*", reason: "channel_not_internal" }],
    };
  }
  const catalogueCeiling =
    input.catalogueTools !== undefined
      ? input.catalogueTools
      : input.agentType === null
        ? null
        : (agentCatalogueEntry(input.agentType)?.tools ?? []);
  const catalogueSet = catalogueCeiling ? new Set(catalogueCeiling) : null;

  const allowedTools: string[] = [];
  const toolPermissions: Record<string, PermissionName | null> = {};
  const seen = new Set<string>();
  for (const tool of input.allowedTools) {
    if (seen.has(tool)) continue;
    seen.add(tool);

    if (isToolDenied(tool) || agentToolEffect(tool) === null) {
      refused.push({ tool, reason: "denied" });
      continue;
    }
    if (!isRegisteredAgentToolId(tool)) {
      refused.push({ tool, reason: "unknown_tool" });
      continue;
    }
    if (catalogueSet && !catalogueSet.has(tool)) {
      refused.push({ tool, reason: "not_in_catalogue" });
      continue;
    }
    const capabilityNames = firstSliceCapabilityNamesForToolIds([tool]);
    if (
      input.grantedCapabilities != null &&
      capabilityNames.length > 0 &&
      !capabilityNames.every((name) => input.grantedCapabilities?.includes(name))
    ) {
      refused.push({ tool, reason: "not_granted" });
      continue;
    }
    const permission = agentToolPermission(tool);
    if (permission) {
      if (!grantHoldsPermission(input.actor, permission)) {
        refused.push({ tool, reason: "actor_permission" });
        continue;
      }
      if (input.parentGrant && !grantHoldsPermission(input.parentGrant, permission)) {
        refused.push({ tool, reason: "parent_grant" });
        continue;
      }
    }
    toolPermissions[tool] = permission;
    allowedTools.push(tool);
  }
  return { allowedTools, toolPermissions, refused };
}

/** The tools a catalogue type may propose with, used by the authority summary. */
export function catalogueToolsForAgentType(agentType: string): string[] {
  return agentCatalogueEntry(agentType)?.tools ?? [];
}
