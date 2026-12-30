import {
  isPermissionKey,
  PERMISSIONS,
  type PermissionKey,
  ROLE_PERMISSIONS,
  STAFF_ROLES,
} from "./permissions";
import {
  isKnownPermission,
  type PermissionName,
  type VerticalPermissionKey,
} from "./vertical-permissions";

/**
 * Capability declarations for the spec projection (see docs/2026-11-16/PERMISSION-PROJECTION-RFC.md).
 *
 * One table per axis — component, route, action — and every rule is expressed in the same permission keys the server
 * guards already use. A rule may reference a `PERMISSIONS` value or a name a vertical declared for this table's
 * consumer; the kernel vocabulary itself stays closed (VER-03 item 7).
 *
 * Rules are optional. The default depends on the surface (RFC decision 17):
 *   - an unlisted component in `adminComponentSchemas` is **hidden** (operator tools fail closed, and the catalog
 *     completeness test requires every one of them to be classified here, even as `{}` for public);
 *   - an unlisted component in `coreComponentSchemas` (login, storefront) is **public**.
 *
 * An empty rule (`{}`) is a legal, deliberate "public" classification.
 */
export type PermissionRule = {
  /** Every permission listed must be held. */
  all?: readonly PermissionName[];
  /** At least one permission listed must be held. */
  any?: readonly PermissionName[];
};

/**
 * Any staff permission — the `home` rule. Derived from the role bundles so it cannot drift when a role changes:
 * "may use any admin surface" means "holds at least one permission a staff role grants".
 *
 * The customer bundle is subtracted: a staff role also carries `storefront:view`, so a plain union would let a
 * storefront-only customer satisfy the admin home rule. Subtracting what `customer` grants keeps the rule equivalent to
 * "any permission that only staff can hold".
 */
const CUSTOMER_PERMISSIONS = new Set<PermissionKey>(ROLE_PERMISSIONS.customer);

export const STAFF_PERMISSION_ANY: readonly PermissionKey[] = Array.from(
  new Set(STAFF_ROLES.flatMap((role) => ROLE_PERMISSIONS[role])),
).filter((permission) => !CUSTOMER_PERMISSIONS.has(permission));

const READ_PLATFORM: PermissionRule = { all: [PERMISSIONS.RELEASES_PLATFORM_READ] };
const WRITE_PLATFORM: PermissionRule = { all: [PERMISSIONS.RELEASES_PLATFORM_WRITE] };
const MANAGE_PLATFORM_ADMIN_REGISTRY: PermissionRule = {
  all: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
};
const MANAGE_SCOPE_OR_AUTH: PermissionRule = {
  any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE],
};
const AGENTS_READ: PermissionRule = { all: [PERMISSIONS.CONTENT_DRAFT_WRITE] };
const AGENTS_ACCESS_READ: PermissionRule = {
  all: [PERMISSIONS.CONTENT_DRAFT_WRITE],
  any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE],
};
const MANAGE_PLATFORM_LLM: PermissionRule = {
  all: [PERMISSIONS.PLATFORM_LLM_MANAGE],
};
const MANAGE_PLATFORM_LANGUAGE: PermissionRule = {
  all: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
};

/**
 * Admin catalog components → the capability a session needs to receive them in a spec.
 *
 * Every entry of `adminComponentSchemas` must appear here (enforced by the catalog completeness test). Structural
 * components (`AdminShell`, the tab containers/gates) and self-service surfaces (`AccountSecurityForm`) are classified
 * as public because they carry no cross-tenant data of their own — their data calls are still guarded server-side.
 */
export const COMPONENT_PERMISSIONS: Record<string, PermissionRule> = {
  // structural / self-service
  AdminShell: {},
  AccessAdmin: {},
  AccessTab: {},
  IntegrationsTabs: {},
  AdminTab: {},
  AccountSecurityForm: {},
  /** The personal account page container: it carries no data of its own; the shell renders its chrome. */
  AccountPage: {},
  /**
   * The caller's own account page (L59). Self-service like `AccountSecurityForm`: every signed-in person may see their
   * own identity and abilities, and the page's writes are self-targeted (`PATCH /me/profile`, the password-reset
   * request). Its data calls are still guarded server-side.
   */
  AccountAdminForm: {},
  /**
   * The caller's own display language for the admin interface (M3). The card now lives inside My
   * account, whose own route is self-service; it reads/saves only the signed-in caller's own
   * preference through self-only endpoints. A storefront-only customer who can open the account
   * page may set it; it has no effect on the public storefront. The option list always names every
   * seeded admin pack, never site locales.
   */
  DisplayLanguageForm: {},
  NoAccessPanel: {},

  // dashboard
  AdminHome: { any: STAFF_PERMISSION_ANY },
  /** RFC §9.0 launcher: staff can see the card; the server authority decides whether a start is possible. */
  AgentLauncher: { any: STAFF_PERMISSION_ANY },

  // content, pages, layouts
  PageEntryAdmin: { all: [PERMISSIONS.PAGE_DRAFT_WRITE] },
  ContentEntryAdmin: { all: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
  LayoutEntryAdmin: { all: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },

  // auth / team / scope
  AuthSettingsForm: { all: [PERMISSIONS.AUTH_MANAGE] },
  LoginBrandingForm: { all: [PERMISSIONS.AUTH_MANAGE] },
  UsersAdminForm: MANAGE_SCOPE_OR_AUTH,
  ScopeAdminForm: MANAGE_SCOPE_OR_AUTH,

  // integrations
  IntegrationsCommsForm: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  CommsDeliveriesAdmin: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  CommsContactsAdmin: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  CommsInboxAdmin: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  WebhookSubscriptionsAdmin: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  /**
   * Tenant AI console (LLM RFC §6.4/§8/§10). Models, Limits and AI usage all read the same console
   * payload (providers, keys, models, policy, usage), which the server opens to `integrations:manage`
   * (the only tenant role holding it is admin, which also holds the narrower writes). The console's
   * in-page affordances still gate limit edits on their own permissions; a future wider reader would
   * see those forms read-only.
   */
  LlmSettingsAdmin: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  LlmLimitsTabs: {},
  LlmLimitTab: {},
  IntegrationsOAuthForm: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },

  // agents
  AgentsAdmin: {},
  AgentsAdminForm: AGENTS_READ,
  AgentAccessForm: AGENTS_ACCESS_READ,
  AgentRunHistory: AGENTS_READ,
  /**
   * RFC §9.4 reviewer queue: the read audience is the drafts routes' own access list (`DRAFT_READ_PERMISSIONS` in
   * `agent/http/routes/drafts.ts`): any permission that lets a person act on some draft kind may read the queue. Keep
   * the two lists equal by intent — a narrower component rule would hide from the browser a panel the API would answer.
   */
  AgentReviewQueue: {
    any: [
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.RUNTIME_READ,
      PERMISSIONS.RUNTIME_DEFINE,
      PERMISSIONS.TENANT_MANAGE,
      PERMISSIONS.AGENT_MANAGE,
    ],
  },
  /**
   * RFC §9.0/§9.1 composer and workspace. Both are real manifest routes, reachable by any staff member so the
   * server's own authority/ownership answer can be shown as a disabled explanation instead of an empty card. The
   * routes behind them still enforce the actor's permissions.
   */
  AgentCreateComposer: { any: STAFF_PERMISSION_ANY },
  AgentRunWorkspace: { any: STAFF_PERMISSION_ANY },
  /** The policy panel edits tenant settings (`auth:manage`) and toggles switches (`agent:manage`). */
  AgentPolicyForm: { any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.AGENT_MANAGE] },

  // observability
  AnalyticsEventsAdmin: { all: [PERMISSIONS.ANALYTICS_VIEW] },
  ErrorsAdmin: { all: [PERMISSIONS.ANALYTICS_VIEW] },
  FeatureFlagsAdmin: { all: [PERMISSIONS.FLAGS_WRITE] },
  SessionReplayAdmin: { all: [PERMISSIONS.SESSION_REPLAY] },
  TracesAdmin: { all: [PERMISSIONS.TRACES_VIEW] },
  AudiencesAdmin: { all: [PERMISSIONS.TENANT_MANAGE] },
  // Forms are content-shaped: whoever may draft content may author a form; publishing needs CONTENT_PUBLISH at
  // the route (the panel is visible to drafters so they can prepare, and the publish call is rejected without it).
  FormsAdmin: { all: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
  SiteDomainForm: { all: [PERMISSIONS.TENANT_MANAGE] },
  SiteLocalesForm: { all: [PERMISSIONS.TENANT_MANAGE] },
  // A workflow drafter or runtime reader may open the list and editor to read/author drafts. `runtime:define` is
  // deliberately not a way in: it is the publish/start capability, not the read/author capability (D-019).
  WorkflowsAdmin: { any: [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_READ] },
  // The editor is the same surface as the list — its capability is the workflow panel's, not a second rule.
  WorkflowEditorAdmin: { any: [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_READ] },

  // platform console
  PlatformTenantsAdmin: READ_PLATFORM,
  /** Platform-operator tenant onboarding: creating a tenant is a platform write (`releases:platform_write`). */
  PlatformTenantOnboarding: WRITE_PLATFORM,
  SchedulesAdmin: READ_PLATFORM,
  /** Platform-only admin panel/route definitions. Tenant orgs never receive the platform surface manifest. */
  AdminRoutesManager: MANAGE_PLATFORM_ADMIN_REGISTRY,
  /** Platform-only `Platform LLM` console (`/admin/platform/llm`). */
  PlatformLlmAdmin: MANAGE_PLATFORM_LLM,
  /** Platform-only admin fallback language setting (`/admin/platform/language-fallback`). */
  PlatformAdminFallbackForm: MANAGE_PLATFORM_LANGUAGE,
};

/**
 * Admin nav ids → capability (RFC decisions 17 and 21). Keyed by the nav `id` the layout seeds carry, because the
 * rendered hrefs differ per shell while the id is stable. A nav item whose id is unlisted keeps its default:
 * visible when the surrounding shell is public, filtered with the rest otherwise.
 */
export const ADMIN_ROUTE_PERMISSIONS: Record<string, PermissionRule> = {
  home: { any: STAFF_PERMISSION_ANY },
  pages: { all: [PERMISSIONS.PAGE_DRAFT_WRITE] },
  content: { all: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
  // Forms is content-shaped, like `FormsAdmin` itself: drafters author, publishing is a separate action capability.
  forms: { all: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
  layout: { all: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
  auth: { all: [PERMISSIONS.AUTH_MANAGE] },
  login: { all: [PERMISSIONS.AUTH_MANAGE] },
  integrations: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  /** Tenant Models surface (`/admin/settings/ai`); the AI console payload needs `integrations:manage`. */
  ai: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  /** Nav node id for Models (the route id is `ai`); same capability as the route. */
  models: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  /** AI → Limits (`/admin/settings/ai/limits`); edits stay gated on the narrower permissions in-page. */
  "ai.limits": { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  limits: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  /** Observability → AI usage (`/admin/settings/ai-usage`); reads the org usage management payload. */
  "ai.usage": { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  "ai-usage": { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  access: MANAGE_SCOPE_OR_AUTH,
  users: MANAGE_SCOPE_OR_AUTH,
  scope: MANAGE_SCOPE_OR_AUTH,
  agents: AGENTS_READ,
  agents_access: AGENTS_ACCESS_READ,
  agents_runs: AGENTS_READ,
  audiences: { all: [PERMISSIONS.TENANT_MANAGE] },
  domain: { all: [PERMISSIONS.TENANT_MANAGE] },
  languages: { all: [PERMISSIONS.TENANT_MANAGE] },
  // Drafters author and runtime readers read — matching the route's `definition-reader` mode. An admin holds both
  // (and `workflows:draft`); a `runtime:define`-only session is not admitted by this rule.
  workflows: { any: [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_READ] },
  analytics: { all: [PERMISSIONS.ANALYTICS_VIEW] },
  errors: { all: [PERMISSIONS.ANALYTICS_VIEW] },
  flags: { all: [PERMISSIONS.FLAGS_WRITE] },
  replay: { all: [PERMISSIONS.SESSION_REPLAY] },
  traces: { all: [PERMISSIONS.TRACES_VIEW] },
  platform: READ_PLATFORM,
  /** Platform-only onboarding route (`/admin/platform/onboarding`); creating a tenant requires platform write. */
  platform_onboarding: WRITE_PLATFORM,
  /** Platform-only LLM console nav/route (`/admin/platform/llm`); never tenant-grantable. */
  platform_llm: MANAGE_PLATFORM_LLM,
  /**
   * Platform console personal account page (`/admin/platform/account`): readable by the platform
   * console role (`READ_PLATFORM`). The display-language card inside it is a self-only preference;
   * the platform fallback stays on its own operator-only route.
   */
  platform_account: READ_PLATFORM,
  /**
   * Platform fallback language setting (`/admin/platform/language-fallback`): platform-only write
   * permission; never tenant-grantable and never self-service.
   */
  platform_language_settings: MANAGE_PLATFORM_LANGUAGE,
  /**
   * The dashboard shortcut to identity-provider entries. Letting a storefront-only customer see it was one of the
   * "unlisted = public" holes (AUTH nav completeness): the entry is content an editor may author, and auth-sensitive,
   * so it is granted to either capability.
   */
  auth_providers: { any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.CONTENT_DRAFT_WRITE] },
  /**
   * Self-service: MFA, sessions and password live on the caller's own account, so every signed-in person may open it.
   * An **explicit** `{}` matters — an unlisted id is indistinguishable from a forgotten one (decision 17), and the
   * shell's account link is filtered through this table like every other nav entry.
   */
  account_security: {},
  /** The account page itself (L59): the caller's own identity, so every signed-in person may open it. */
  account: {},
  /** Legacy self-service id kept for stored shells; the same self-service classification. */
  security: {},
};

/**
 * Mutating catalog actions → capability. Read/load actions are intentionally absent: they are reachable only from a
 * component the projection already withheld, and the API guard remains the authority.
 */
export const ACTION_PERMISSIONS: Record<string, PermissionRule> = {
  // platform console writes
  createPlatformTenant: WRITE_PLATFORM,
  backfillPlatformTenants: WRITE_PLATFORM,
  repairPlatformNotificationTemplates: WRITE_PLATFORM,
  invitePlatformTenant: WRITE_PLATFORM,
  ackPlatformTenant: WRITE_PLATFORM,
  promotePlatformTenant: WRITE_PLATFORM,
  rollbackPlatformTenant: WRITE_PLATFORM,
  deletePlatformTenant: WRITE_PLATFORM,
  purgePlatformTenant: WRITE_PLATFORM,
  createSchedule: WRITE_PLATFORM,
  runSchedule: WRITE_PLATFORM,
  pauseSchedule: WRITE_PLATFORM,
  setSchedulePattern: WRITE_PLATFORM,
  setScheduleDryRun: WRITE_PLATFORM,
  deleteSchedule: WRITE_PLATFORM,

  // platform-owned admin panel/route registry (platform-only permission, never tenant-grantable)
  createPlatformAdminRoute: MANAGE_PLATFORM_ADMIN_REGISTRY,
  savePlatformAdminRoute: MANAGE_PLATFORM_ADMIN_REGISTRY,
  publishPlatformAdminRoute: MANAGE_PLATFORM_ADMIN_REGISTRY,
  archivePlatformAdminRoute: MANAGE_PLATFORM_ADMIN_REGISTRY,
  createPlatformAdminPanel: MANAGE_PLATFORM_ADMIN_REGISTRY,
  savePlatformAdminPanel: MANAGE_PLATFORM_ADMIN_REGISTRY,
  publishPlatformAdminPanel: MANAGE_PLATFORM_ADMIN_REGISTRY,
  archivePlatformAdminPanel: MANAGE_PLATFORM_ADMIN_REGISTRY,

  // publishing
  publishLayoutEntry: { all: [PERMISSIONS.LAYOUT_PUBLISH] },
  publishContentEntry: { all: [PERMISSIONS.CONTENT_PUBLISH] },

  // drafts
  saveLayoutEntry: { all: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
  saveContentEntry: { all: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
  saveRoutingPage: { all: [PERMISSIONS.PAGE_DRAFT_WRITE] },

  // flags and team
  updateFlag: { all: [PERMISSIONS.FLAGS_WRITE] },
  archiveFlag: { all: [PERMISSIONS.FLAGS_WRITE] },
  unarchiveFlag: { all: [PERMISSIONS.FLAGS_WRITE] },
  claimFlagOwner: { all: [PERMISSIONS.FLAGS_WRITE] },
  clearFlagOwner: { all: [PERMISSIONS.FLAGS_WRITE] },
  inviteTeamUser: { all: [PERMISSIONS.AUTH_MANAGE] },
  // The role route accepts `scope:manage` or `auth:manage` (an access manager is capped by role, not refused); the
  // action table must name the same authority or the projection strips a control the route would allow.
  updateTeamUserRole: MANAGE_SCOPE_OR_AUTH,
  /**
   * L59 lifecycle actions. They are declared in the catalogue so a spec can bind them; the route re-applies its own
   * guards (access-manager cap, last admin) and the client disables controls only as an affordance.
   */
  deactivateTeamUser: MANAGE_SCOPE_OR_AUTH,
  reactivateTeamUser: MANAGE_SCOPE_OR_AUTH,
  unlockTeamUser: MANAGE_SCOPE_OR_AUTH,
  removeTeamUserFromStore: MANAGE_SCOPE_OR_AUTH,
  resetTeamUserMfa: MANAGE_SCOPE_OR_AUTH,
  sendTeamUserPasswordReset: MANAGE_SCOPE_OR_AUTH,
  updateTeamUserProfile: MANAGE_SCOPE_OR_AUTH,
  /** Self-service: the account page's own display-name edit, like Account security. */
  updateOwnProfile: {},
  /**
   * Self display-language preference. Self-only like `updateOwnProfile`: the account-preferences
   * route never accepts a target user id and requires only an authenticated human. Any user who can
   * open My account can set their own; it never changes another user or a site locale.
   */
  saveDisplayLanguage: {},
  /** Platform fallback language write: platform-only, never self-service. */
  savePlatformAdminLanguage: MANAGE_PLATFORM_LANGUAGE,

  // tenant AI console (LLM RFC §6.4/§8/§10): keys/providers/models need integrations:manage;
  // policy/member policy writes need an agent-policy permission.
  sendCommsTestEmail: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  createLlmProvider: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  updateLlmProvider: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  createLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  updateLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  rotateLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  disableLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  enableLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  revokeLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  testLlmCredential: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  previewLlmProviderModels: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  importLlmProviderModels: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  refreshLlmCredentialModels: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  addLlmModel: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  setLlmModelAvailability: { all: [PERMISSIONS.INTEGRATIONS_MANAGE] },
  saveLlmOrgPolicy: { any: [PERMISSIONS.AGENT_MANAGE, PERMISSIONS.AUTH_MANAGE] },
  saveLlmMemberPolicy: { any: [PERMISSIONS.AGENT_MANAGE, PERMISSIONS.AUTH_MANAGE] },

  // platform-only Platform LLM console (platform:llm_manage, never tenant-grantable)
  previewPlatformLlmProviderSetup: MANAGE_PLATFORM_LLM,
  createPlatformLlmProviderSetup: MANAGE_PLATFORM_LLM,
  createPlatformLlmCredentialSetup: MANAGE_PLATFORM_LLM,
  updatePlatformLlmProvider: MANAGE_PLATFORM_LLM,
  setPlatformLlmProviderStatus: MANAGE_PLATFORM_LLM,
  createPlatformLlmCredential: MANAGE_PLATFORM_LLM,
  updatePlatformLlmCredential: MANAGE_PLATFORM_LLM,
  governPlatformLlmCredential: MANAGE_PLATFORM_LLM,
  setPlatformLlmCredentialStatus: MANAGE_PLATFORM_LLM,
  rotatePlatformLlmCredential: MANAGE_PLATFORM_LLM,
  revokePlatformLlmCredential: MANAGE_PLATFORM_LLM,
  testPlatformLlmCredential: MANAGE_PLATFORM_LLM,
  refreshPlatformLlmCredentialModels: MANAGE_PLATFORM_LLM,
  addPlatformLlmModel: MANAGE_PLATFORM_LLM,
  setPlatformLlmModelAvailability: MANAGE_PLATFORM_LLM,
  setPlatformLlmDefaultCredential: MANAGE_PLATFORM_LLM,
  savePlatformLlmPolicy: MANAGE_PLATFORM_LLM,
  savePlatformOrgLlmPolicy: MANAGE_PLATFORM_LLM,
  deletePlatformOrgLlmPolicy: MANAGE_PLATFORM_LLM,
};

/**
 * Whether a granted permission set satisfies a rule.
 *
 * `undefined` and `{}` are both "no requirement" — the caller uses the surface default (decision 17) to decide what an
 * *unclassified* component means; this function only answers the rule itself.
 */
export function matchesPermissionRule(
  rule: PermissionRule | undefined,
  granted: ReadonlySet<string>,
): boolean {
  if (!rule) return true;
  if (rule.all && !rule.all.every((permission) => granted.has(permission))) return false;
  if (rule.any && rule.any.length > 0 && !rule.any.some((permission) => granted.has(permission)))
    return false;
  return true;
}

/**
 * Every permission name the three tables reference that is not part of the kernel vocabulary.
 *
 * Such a name can only be legal because a vertical declared it, so this is the list the boot check below
 * validates. The walk lives here, next to the tables that can drift, rather than in the validator.
 */
export function verticalPermissionReferences(): readonly VerticalPermissionKey[] {
  const referenced = new Set<VerticalPermissionKey>();
  const rules: readonly PermissionRule[] = [
    ...Object.values(COMPONENT_PERMISSIONS),
    ...Object.values(ADMIN_ROUTE_PERMISSIONS),
    ...Object.values(ACTION_PERMISSIONS),
  ];
  for (const rule of rules) {
    for (const permission of [...(rule.all ?? []), ...(rule.any ?? [])]) {
      if (!isPermissionKey(permission)) referenced.add(permission);
    }
  }
  return [...referenced];
}

/**
 * Fail closed when a projection table names a vertical permission no registered manifest declares.
 *
 * Called by the composition root immediately after the vertical manifests register, before the server
 * accepts traffic. Without registration the reference is a dead rule: `matchesPermissionRule` would
 * withdraw the orders panel and nav item from every session and nothing would say why.
 */
export function assertCapabilityPermissionReferences(): void {
  const unregistered = verticalPermissionReferences().filter((key) => !isKnownPermission(key));
  if (unregistered.length === 0) return;
  throw new Error(
    `capability tables reference vertical permissions no registered manifest declares: ${unregistered.join(", ")}; register the vertical manifest during composition (registerVerticalManifest)`,
  );
}
