/**
 * Platform auth laws — shared by API server and edge worker.
 *
 * STABLE (change via deploy + ZITADEL role key sync):
 *   - PERMISSIONS — capability keys checked by requirePermission()
 *   - PLATFORM_ROLES — role keys recognized from ZITADEL tokens
 *   - ROLE_PERMISSIONS — what each role key means (role → permissions)
 *
 * This file is the **core** vocabulary only. A vertical's permissions and role bundles live in that
 * vertical's manifest and are registered at boot (`vertical-permissions.ts`, VER-03 item 7): the
 * kernel stopped authoring `commerce:*`, and the union below is the closed kernel set.
 *
 * RUNTIME (no redeploy — ZITADEL admin / Users UI):
 *   - Which user holds which role key for an org
 *   - Invite, revoke, role assignment changes
 *
 * Canonical spec: docs/2026-08-03/ACCESS-AND-ROLES.md
 */

import type { PermissionName } from "./vertical-permissions";

/** Platform-wide permission keys — same for every store (org). */
export const PERMISSIONS = {
  STOREFRONT_VIEW: "storefront:view",
  CONTENT_DRAFT_WRITE: "content:draft_write",
  CONTENT_PUBLISH: "content:publish",
  LAYOUT_DRAFT_WRITE: "layout:draft_write",
  LAYOUT_PUBLISH: "layout:publish",
  PAGE_DRAFT_WRITE: "page:draft_write",
  PAGE_PUBLISH: "page:publish",
  AUTH_MANAGE: "auth:manage",
  /** Tags, teams, Keto bindings, user invite (all roles except admin). */
  SCOPE_MANAGE: "scope:manage",
  /** Events, dashboards, funnels. */
  ANALYTICS_VIEW: "analytics:view",
  /** Jaeger-lite distributed traces in admin. */
  TRACES_VIEW: "traces:view",
  /** Watch rrweb session replays (PII — separate from analytics). */
  SESSION_REPLAY: "session:replay",
  FLAGS_WRITE: "flags:write",
  TENANT_MANAGE: "tenant:manage",
  /** LLM/comms BYOK and external connection settings. */
  INTEGRATIONS_MANAGE: "integrations:manage",
  AGENT_MANAGE: "agent:manage",
  /**
   * Create and edit workflow **drafts** only. Deliberately distinct from `runtime:define`: it is the one workflow
   * capability an agent may hold, and it never permits publishing, retiring or starting a workflow (RFC-WORKFLOW-005
   * §D7, discoveries D-019).
   */
  WORKFLOWS_DRAFT: "workflows:draft",
  RUNTIME_DEFINE: "runtime:define",
  /** Read aggregate definitions without being able to change them. Granted to the eval service. */
  RUNTIME_READ: "runtime:read",
  /** Read the tenant's own audit stream (who changed what). */
  AUDIT_READ: "audit:read",
  /** List report exports and mint download links (RFC-REPORTS-001 §10). */
  REPORTS_READ: "reports:read",
  /** Create and revoke report exports. Separate from read: producing a file is an exfiltration-shaped act. */
  REPORTS_EXPORT: "reports:export",
  /**
   * A workflow run may produce a file from its data (SRV-DO-05). Separate from any dataset read: the reports service checks the
   * dataset permission too, so this key authorises the *act of exporting*, not access to the data.
   */
  WORKFLOW_EXPORT: "workflow:export",
  /** Platform-only: read releases across tenants. */
  RELEASES_PLATFORM_READ: "releases:platform_read",
  /** Platform-only: promote/rollback releases across tenants. */
  RELEASES_PLATFORM_WRITE: "releases:platform_write",
  /** Platform-only: read a tenant's eval context. */
  EVAL_TENANT_READ: "eval:tenant_read",
  /** Platform-only: write an eval decision for a tenant. */
  EVAL_RECORD_WRITE: "eval:record_write",
  /** Platform-only: read the cross-org audit stream. */
  PLATFORM_AUDIT_READ: "platform:audit_read",
  /** Platform-only: create, edit, publish and archive admin panel and route definitions. */
  PLATFORM_ADMIN_ROUTES_MANAGE: "platform:admin_routes_manage",
  /** Platform-only: manage platform-owned content referenced by admin panels (never tenant content). */
  PLATFORM_ADMIN_CONTENT_MANAGE: "platform:admin_content_manage",
  /**
   * Platform-only: set the platform-wide admin-UI fallback language and manage admin label packs
   * (`RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE` D16, §9). Admin UI language is platform-owned; the
   * key is absent from the tenant grant list, so it is never tenant-grantable. A user's own admin
   * language preference is self-service and needs no permission beyond authentication.
   */
  PLATFORM_ADMIN_LANGUAGE_MANAGE: "platform:admin_language_manage",
  /**
   * Platform-only: manage the platform LLM surface — providers, platform credentials and their
   * governance, platform policy/hard caps, per-org overrides and usage (RFC-LLM §4/§10/§11).
   * Tenant LLM administration uses `integrations:manage` and the agent-policy permissions; this key
   * is never tenant-grantable and is never implied by agent approval/reviewer permissions.
   */
  PLATFORM_LLM_MANAGE: "platform:llm_manage",
  /** Read release records. Admin-only until a dedicated release role exists. */
  RELEASES_READ: "releases:read",
  /** Create release records and move them to ready. Admin-only until a dedicated release role exists. */
  RELEASES_WRITE: "releases:write",
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const PLATFORM_ROLES = [
  "admin",
  "access_manager",
  "publisher",
  "editor",
  "analyst",
  "replay_viewer",
  "trace_viewer",
  "flags_manager",
  "customer",
] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/** Org team roles — every platform role except storefront-only customer. */
export type StaffRole = Exclude<PlatformRole, "customer">;

export const STAFF_ROLES = PLATFORM_ROLES.filter((role): role is StaffRole => role !== "customer");

const ALL_PERMISSIONS: readonly PermissionKey[] = Object.values(PERMISSIONS);

/**
 * Permissions a **tenant** role may hold.
 *
 * This is an explicit grant list, not a subtraction (AUTH-02): the earlier shape was
 * `ALL_PERMISSIONS - PLATFORM_ONLY`, so a permission added to the catalogue was handed to tenant roles —
 * including `admin` — until someone remembered to add it to the platform-only list. New capabilities are
 * cross-tenant by default often enough (releases, eval, platform audit) that the safe default is "not
 * granted", and granting is the deliberate act.
 *
 * Adding a tenant capability therefore means adding it here; forgetting to means the permission is
 * platform-only, which fails closed.
 */
export const TENANT_GRANTABLE_PERMISSIONS: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.CONTENT_PUBLISH,
  PERMISSIONS.LAYOUT_DRAFT_WRITE,
  PERMISSIONS.LAYOUT_PUBLISH,
  PERMISSIONS.PAGE_DRAFT_WRITE,
  PERMISSIONS.PAGE_PUBLISH,
  PERMISSIONS.AUTH_MANAGE,
  PERMISSIONS.SCOPE_MANAGE,
  PERMISSIONS.ANALYTICS_VIEW,
  PERMISSIONS.TRACES_VIEW,
  PERMISSIONS.SESSION_REPLAY,
  PERMISSIONS.FLAGS_WRITE,
  PERMISSIONS.TENANT_MANAGE,
  PERMISSIONS.INTEGRATIONS_MANAGE,
  PERMISSIONS.AGENT_MANAGE,
  PERMISSIONS.WORKFLOWS_DRAFT,
  PERMISSIONS.RUNTIME_DEFINE,
  PERMISSIONS.RUNTIME_READ,
  PERMISSIONS.AUDIT_READ,
  PERMISSIONS.REPORTS_READ,
  PERMISSIONS.REPORTS_EXPORT,
  PERMISSIONS.WORKFLOW_EXPORT,
  PERMISSIONS.RELEASES_READ,
  PERMISSIONS.RELEASES_WRITE,
]);

/**
 * Permissions that only a platform identity may hold, derived from the grant list so the two cannot disagree.
 * `admin: ALL_PERMISSIONS` expands against this, so a cross-tenant capability cannot be granted by accident.
 */
export const PLATFORM_ONLY_PERMISSIONS: ReadonlySet<PermissionKey> = new Set(
  ALL_PERMISSIONS.filter((permission) => !TENANT_GRANTABLE_PERMISSIONS.has(permission)),
);

const TENANT_PERMISSIONS: readonly PermissionKey[] = ALL_PERMISSIONS.filter((permission) =>
  TENANT_GRANTABLE_PERMISSIONS.has(permission),
);

const DRAFT_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.LAYOUT_DRAFT_WRITE,
  PERMISSIONS.PAGE_DRAFT_WRITE,
];

/**
 * Workflow drafting is its own capability, not part of the content/layout/page draft bundle: a workflow draft is a
 * different authoring surface with its own publish gate (`runtime:define`), and agents may hold only this half.
 */
const WORKFLOW_DRAFT_PERMISSIONS: readonly PermissionKey[] = [PERMISSIONS.WORKFLOWS_DRAFT];

const PUBLISH_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.CONTENT_PUBLISH,
  PERMISSIONS.LAYOUT_PUBLISH,
  PERMISSIONS.PAGE_PUBLISH,
];

const EDITOR_PERMISSIONS: readonly PermissionKey[] = [
  ...DRAFT_PERMISSIONS,
  ...WORKFLOW_DRAFT_PERMISSIONS,
];

const PUBLISHER_PERMISSIONS: readonly PermissionKey[] = [
  ...DRAFT_PERMISSIONS,
  ...WORKFLOW_DRAFT_PERMISSIONS,
  ...PUBLISH_PERMISSIONS,
];

const ACCESS_MANAGER_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.SCOPE_MANAGE,
];

const ANALYST_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.ANALYTICS_VIEW,
  // An analyst reads reports; exporting is deliberate, so it is granted here and revocable by role.
  PERMISSIONS.REPORTS_READ,
  PERMISSIONS.REPORTS_EXPORT,
];

const REPLAY_VIEWER_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.SESSION_REPLAY,
];

const TRACE_VIEWER_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.TRACES_VIEW,
];

const FLAGS_MANAGER_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.FLAGS_WRITE,
];

const CUSTOMER_PERMISSIONS: readonly PermissionKey[] = [PERMISSIONS.STOREFRONT_VIEW];

/** Platform-wide role → permission bundles. */
export const ROLE_PERMISSIONS: Record<PlatformRole, readonly PermissionKey[]> = {
  admin: TENANT_PERMISSIONS,
  access_manager: ACCESS_MANAGER_PERMISSIONS,
  publisher: PUBLISHER_PERMISSIONS,
  editor: EDITOR_PERMISSIONS,
  analyst: ANALYST_PERMISSIONS,
  replay_viewer: REPLAY_VIEWER_PERMISSIONS,
  trace_viewer: TRACE_VIEWER_PERMISSIONS,
  flags_manager: FLAGS_MANAGER_PERMISSIONS,
  customer: CUSTOMER_PERMISSIONS,
};

export function isPlatformRole(value: string): value is PlatformRole {
  return (PLATFORM_ROLES as readonly string[]).includes(value);
}

/**
 * Platform service-account roles. These are ZITADEL project roles on the platform project, resolved server-side
 * (ZITADEL does not put machine-user project roles in the access token).
 */
export const SERVICE_ROLE_PERMISSIONS: Record<string, readonly PermissionKey[]> = {
  /**
   * The platform operator manages releases *in the platform org* (where wave releases live) and may roll them out
   * across tenants. It therefore needs the ordinary release permissions for its own org plus the platform-only ones.
   */
  platform_operator: [
    PERMISSIONS.RELEASES_READ,
    PERMISSIONS.RELEASES_WRITE,
    PERMISSIONS.RELEASES_PLATFORM_READ,
    PERMISSIONS.RELEASES_PLATFORM_WRITE,
    // Cross-org audit is what makes a wave reviewable; it is platform-only by definition.
    PERMISSIONS.PLATFORM_AUDIT_READ,
    // The platform control plane's admin panel/route registry. These stay platform-only by the
    // additive tenant grant list above; an existing platform_operator gets them without a new role.
    PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
    PERMISSIONS.PLATFORM_ADMIN_CONTENT_MANAGE,
    // Platform admin-UI fallback language and label packs (platform-owned admin labels only). Also
    // platform-only by the additive tenant grant list; existing operators gain it without a new role.
    PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE,
    // Platform LLM control (providers, platform credentials/governance, hard caps, per-org
    // overrides). Platform-only by the additive tenant grant list; no tenant role can hold it.
    PERMISSIONS.PLATFORM_LLM_MANAGE,
  ],
  eval_operator: [
    PERMISSIONS.RUNTIME_READ,
    PERMISSIONS.EVAL_TENANT_READ,
    PERMISSIONS.EVAL_RECORD_WRITE,
  ],
  /** Tenant-scoped eval service account: read-only access to that tenant's definitions/config. */
  eval_reader: [PERMISSIONS.RUNTIME_READ],
};

export function permissionsForServiceRoles(roles: Iterable<string>): PermissionKey[] {
  const permissions = new Set<PermissionKey>();
  for (const role of roles) {
    for (const permission of SERVICE_ROLE_PERMISSIONS[role] ?? []) {
      permissions.add(permission);
    }
  }
  return [...permissions];
}

export function isStaffRole(value: string): value is StaffRole {
  return isPlatformRole(value) && value !== "customer";
}

export function isPermissionKey(value: string): value is PermissionKey {
  return (ALL_PERMISSIONS as readonly string[]).includes(value);
}

/** Expand known ZITADEL role keys into a deduplicated permission list. */
export function expandPermissions(roles: Iterable<PlatformRole>): PermissionKey[] {
  const out = new Set<PermissionKey>();
  for (const role of roles) {
    for (const permission of ROLE_PERMISSIONS[role]) {
      out.add(permission);
    }
  }
  return [...out];
}

/** Expand raw role keys from JWT/userinfo (ignores unknown keys). */
export function expandPermissionsFromKeys(roleKeys: Iterable<string>): PermissionKey[] {
  const roles: PlatformRole[] = [];
  for (const key of roleKeys) {
    if (isPlatformRole(key)) roles.push(key);
  }
  return expandPermissions(roles);
}

/**
 * Guard helper: does a granted set contain the required name?
 *
 * Accepts `PermissionKey | VerticalPermissionKey` (RFC-VERTICAL-PERMISSIONS §3): the kernel vocabulary
 * stays closed, and a vertical's declared key is checked by the same helper without widening
 * `PermissionKey`. `isPermissionKey` remains the runtime test for "is this a *kernel* permission".
 */
export function hasPermission(
  permissions: Iterable<PermissionName>,
  required: PermissionName,
): boolean {
  for (const permission of permissions) {
    if (permission === required) return true;
  }
  return false;
}

/** Visual editor / ?edit=true — any draft_write capability (from expanded permissions). */
export function canDraftFromPermissions(permissions: Iterable<string>): boolean {
  const perms = permissions as PermissionKey[];
  return (
    hasPermission(perms, PERMISSIONS.CONTENT_DRAFT_WRITE) ||
    hasPermission(perms, PERMISSIONS.LAYOUT_DRAFT_WRITE) ||
    hasPermission(perms, PERMISSIONS.PAGE_DRAFT_WRITE)
  );
}

/** Visual editor / ?edit=true — any draft_write capability. */
export function canDraft(roleKeys: Iterable<string>): boolean {
  return canDraftFromPermissions(expandPermissionsFromKeys(roleKeys));
}

/** Staff UI: highest-privilege content/admin role for display. */
export function primaryTeamRole(roles: Iterable<PlatformRole>): PlatformRole | null {
  const set = new Set(roles);
  if (set.has("admin")) return "admin";
  if (set.has("access_manager")) return "access_manager";
  if (set.has("publisher")) return "publisher";
  if (set.has("editor")) return "editor";
  if (set.has("analyst")) return "analyst";
  if (set.has("replay_viewer")) return "replay_viewer";
  if (set.has("trace_viewer")) return "trace_viewer";
  if (set.has("flags_manager")) return "flags_manager";
  if (set.has("customer")) return "customer";
  return null;
}

/** Edge HMAC / legacy single role — defaults to customer when unprivileged. */
export function primaryRoleFromKeys(roleKeys: Iterable<string>): PlatformRole {
  const roles: PlatformRole[] = [];
  for (const key of roleKeys) {
    if (isPlatformRole(key)) roles.push(key);
  }
  return primaryTeamRole(roles) ?? "customer";
}
