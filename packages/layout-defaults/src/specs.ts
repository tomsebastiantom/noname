import { DEFAULT_LOGIN_FORM_MESSAGES, DEFAULT_SIGNUP_FORM_VIEWS } from "@noname/catalog";
import { specProps } from "@noname/documents";
import {
  accessAdminLabels,
  accountCommunicationPrefsLabels,
  accountNotificationsLabels,
  accountSecurityLabels,
  adminAccountLabels,
  adminOverviewLabels,
  adminShellLabels,
  agentCreateLabels,
  agentLauncherLabels,
  agentPolicyAdminLabels,
  agentReviewQueueLabels,
  agentRunWorkspaceLabels,
  agentsAdminLabels,
  analyticsEventsAdminLabels,
  audiencesAdminLabels,
  authSettingsLabels,
  contentAdminLabels,
  displayLanguageLabels,
  featureFlagsAdminLabels,
  formPageLabels,
  formsAdminLabels,
  integrationsCommsContactsLabels,
  integrationsCommsDeliveriesLabels,
  integrationsCommsInboxLabels,
  integrationsCommsLabels,
  integrationsOAuthLabels,
  integrationsWebhooksLabels,
  layoutAdminLabels,
  llmSettingsLabels,
  loginBrandingLabels,
  loginViewLabels,
  pageEntryAdminLabels,
  platformAdminFallbackLabels,
  platformLlmAdminLabels,
  platformOnboardingLabels,
  platformTenantsAdminLabels,
  schedulesAdminLabels,
  scopeAdminLabels,
  sessionReplayAdminLabels,
  siteDomainLabels,
  siteLocalesLabels,
  tracesAdminLabels,
  usersAdminLabels,
  visualEditorShellLabels,
  workflowsAdminLabels,
} from "./labels";
import { ACCESS_ROUTE_PATHS } from "./routes";

export const loginSpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      // Branding is tenant data (login-branding overlay), never catalogue copy: hardcoding a platform
      // name here put demo text in front of every tenant that had not configured its own.
      props: specProps({ layout: "centered" }, {}),
      children: ["form"],
    },
    form: {
      type: "LoginForm",
      props: specProps(
        {
          redirectPath: "/",
          logoUrl: null,
          showPasswordToggle: true,
        },
        {
          views: loginViewLabels,
          footerText: null,
          providers: { google: "Continue with Google" },
          messages: DEFAULT_LOGIN_FORM_MESSAGES,
        },
      ),
    },
  },
};

/**
 * Self-serve signup (G3) — the public acquisition page.
 *
 * Same shape as `loginSpec` on purpose: the auth chrome (`AuthLayout`) around one form block, with every
 * customer-visible string carried as a prop. The component owns the aggregate runtime (request → check email →
 * provisioning → ready); the layout owns what it says. It is reached at `POST`-less `/signup` on the platform
 * host, which is the only surface a person without a tenant can load.
 */
export const signupSpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: specProps({ layout: "centered" }, {}),
      children: ["signup"],
    },
    signup: {
      type: "SignupForm",
      props: specProps(
        {
          // Relative: the platform host serves `/login`, and a new customer lands back there to sign in.
          loginHref: "/login",
          // How often the provisioning screen asks the API for progress. Bounded by the schema.
          pollIntervalMs: 2500,
          slugSuffix: "",
        },
        // Flat props: the four screens' copy is one prop (`views`), like the login form's.
        { views: DEFAULT_SIGNUP_FORM_VIEWS },
      ),
    },
  },
};

/** Neutral storefront starter — no demo flag, promo or "platform demo" copy. */
export const homeDefaultSpec = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: specProps({ direction: "column", gap: 24, align: "stretch" }, {}),
      children: ["header", "intro"],
    },
    header: {
      type: "TextBase",
      props: specProps({ variant: "h1", align: "center" }, { content: "Welcome" }),
    },
    intro: {
      type: "TextBase",
      props: specProps(
        { variant: "body", align: "center" },
        { content: "Your site is ready. Use the visual editor to make it yours." },
      ),
    },
  },
};

function adminPanelSpec(
  children: string[],
  elements: Record<string, unknown>,
): Record<string, unknown> {
  return {
    root: "panel",
    elements: {
      panel: {
        type: "StackBase",
        props: specProps({ direction: "column", gap: 16, align: "stretch" }, {}),
        children,
      },
      ...elements,
    },
  };
}

export const adminShellSpec = {
  root: "shell",
  elements: {
    shell: {
      type: "AdminShell",
      // The shell is a template: the route's panel chrome supplies the description and `activeNav` is computed from
      // the pathname. Both are still required by the schema, so the seed states the absence (`null` / `""`) instead
      // of omitting them — that is what lets the whole catalogue validate.
      props: specProps(
        {
          activeNav: "",
          navItems: [],
          settingsItems: [],
          observabilityItems: [],
          accountItems: [],
          account: {},
          storefrontHref: "/",
        },
        {
          // Base shell copy lives in `labels.ts` (`adminShellLabels`) so the label-pack validator has
          // one typed shell vocabulary and the manifest can carry resolved shell labels. Only the
          // dynamic configuration and the null description stay here.
          ...adminShellLabels,
          description: null,
          nav: {},
          settings: {},
          observability: {},
        },
      ),
      children: [],
    },
  },
};

/** Spec-driven editor chrome labels (loaded by client via loadEditorShellLabels). */
export const visualEditorShellSpec = {
  root: "shell",
  elements: {
    shell: {
      type: "VisualEditorShell",
      props: specProps({ templateName: "", pageContentRef: null }, visualEditorShellLabels),
      children: ["palette", "layers", "canvas", "panel"],
    },
    palette: {
      type: "EditorPalette",
      props: specProps({}, {}),
      children: [],
    },
    layers: {
      type: "EditorLayerTree",
      props: specProps({}, {}),
      children: [],
    },
    canvas: {
      type: "EditorCanvas",
      props: specProps({}, {}),
      children: [],
    },
    panel: {
      type: "EditorPropsPanel",
      props: specProps({}, {}),
      children: [],
    },
  },
};

function panelProps(
  config: Record<string, unknown>,
  title: string,
  description: string | null,
  labels: Record<string, unknown>,
): Record<string, unknown> {
  return specProps(config, { title, description, ...labels });
}

export const adminAuthSpec = adminPanelSpec(["authSettings", "loginBranding"], {
  authSettings: {
    type: "AuthSettingsForm",
    props: panelProps(
      {},
      "Auth settings",
      "Configure sign-in methods, MFA/avatar policy and the login page appearance.",
      authSettingsLabels,
    ),
  },
  loginBranding: {
    type: "LoginBrandingForm",
    props: panelProps(
      { segment: "default", previewLoginHref: "/login" },
      "Login appearance",
      "Edit title, logo, and brand copy on /login. Saved changes are applied to the live login page.",
      loginBrandingLabels,
    ),
  },
});

export const adminIntegrationsSpec = adminPanelSpec(
  ["sectionLlm", "sectionComms", "sectionInbox", "sectionWebhooks", "sectionOAuth"],
  {
    sectionLlm: {
      type: "AdminCollapsibleSection",
      props: specProps(
        { defaultOpen: true },
        {
          title: "AI & LLM",
          description:
            "Providers, API keys, models, limits and usage. Keys are stored in Vault and never returned to the browser.",
        },
      ),
      children: ["loadLlmSettings", "llmSettings"],
    },
    sectionComms: {
      type: "AdminCollapsibleSection",
      props: specProps(
        { defaultOpen: false },
        {
          title: "Email & delivery",
          description: "Transactional email provider, delivery log, and retries.",
        },
      ),
      children: [
        "loadIntegrationsComms",
        "integrationsComms",
        "loadCommsDeliveries",
        "commsDeliveries",
        "loadCommsContacts",
        "commsContacts",
        "loadCommsObserveReport",
      ],
    },
    sectionInbox: {
      type: "AdminCollapsibleSection",
      props: specProps(
        { defaultOpen: false },
        {
          title: "In-app inbox",
          description:
            "Preview of your signed-in user's inbox feed (same as Account → Notifications).",
        },
      ),
      children: ["loadCommsInbox", "commsInbox"],
    },
    sectionWebhooks: {
      type: "AdminCollapsibleSection",
      props: specProps(
        { defaultOpen: false },
        {
          title: "Webhooks",
          description: "Outbound HTTPS subscriptions and delivery log.",
        },
      ),
      children: ["loadWebhookSubscriptions", "webhookSubscriptions"],
    },
    sectionOAuth: {
      type: "AdminCollapsibleSection",
      props: specProps(
        { defaultOpen: false },
        {
          title: "External OAuth",
          description: "Third-party connections via Nango (when enabled on server).",
        },
      ),
      children: ["loadIntegrationsOAuth", "integrationsOAuth"],
    },
    loadLlmSettings: {
      type: "MountAction",
      props: specProps({ action: "loadLlmSettings" }, {}),
    },
    llmSettings: {
      type: "LlmSettingsAdmin",
      props: panelProps(
        {},
        llmSettingsLabels.title,
        llmSettingsLabels.description,
        llmSettingsLabels,
      ),
    },
    loadIntegrationsComms: {
      type: "MountAction",
      props: specProps({ action: "loadIntegrationsComms" }, {}),
    },
    integrationsComms: {
      type: "IntegrationsCommsForm",
      props: panelProps(
        {},
        "Email / comms",
        "Configure Resend or Twilio for transactional email. API keys go to Vault; from-address stays in tenant settings.",
        integrationsCommsLabels,
      ),
    },
    loadCommsDeliveries: {
      type: "MountAction",
      props: specProps({ action: "loadCommsDeliveries" }, {}),
    },
    commsDeliveries: {
      type: "CommsDeliveriesAdmin",
      props: panelProps(
        {},
        "Delivery log",
        "Recent outbound email for this organization. Retry failed deliveries after fixing provider credentials.",
        integrationsCommsDeliveriesLabels,
      ),
    },
    commsContacts: {
      type: "CommsContactsAdmin",
      props: panelProps(
        {},
        "People",
        "Everyone this organization can message, with consent and suppression state. Use “Why send?” to ask the gate.",
        integrationsCommsContactsLabels,
      ),
    },
    loadCommsContacts: {
      type: "MountAction",
      props: specProps({ action: "loadCommsContacts" }, {}),
    },
    loadCommsObserveReport: {
      type: "MountAction",
      props: specProps({ action: "loadCommsObserveReport" }, {}),
    },
    loadCommsInbox: {
      type: "MountAction",
      props: specProps({ action: "loadCommsInbox" }, {}),
    },
    commsInbox: {
      type: "CommsInboxAdmin",
      props: panelProps(
        {},
        "In-app inbox",
        "Your signed-in user's in-app notifications (same feed as Account → Notifications). Org delivery config is above; use the storefront account page for end-customer inbox.",
        integrationsCommsInboxLabels,
      ),
    },
    loadWebhookSubscriptions: {
      type: "MountAction",
      props: specProps({ action: "loadWebhookSubscriptions" }, {}),
    },
    webhookSubscriptions: {
      type: "WebhookSubscriptionsAdmin",
      props: panelProps(
        {},
        "Outbound webhooks",
        "Register HTTPS endpoints that receive signed JSON events from this organization.",
        integrationsWebhooksLabels,
      ),
    },
    loadIntegrationsOAuth: {
      type: "MountAction",
      props: specProps({ action: "loadIntegrationsOAuth" }, {}),
    },
    integrationsOAuth: {
      type: "IntegrationsOAuthForm",
      props: panelProps(
        {},
        "External integrations",
        "Connect third-party services for this organization. Available apps and logos are loaded automatically — only connection references are stored here; credentials stay encrypted off-platform.",
        integrationsOAuthLabels,
      ),
    },
  },
);

export const adminFlagsSpec = adminPanelSpec(["loadFlags", "flagsAdmin"], {
  loadFlags: {
    type: "MountAction",
    props: specProps({ action: "listFlags" }, {}),
  },
  flagsAdmin: {
    type: "FeatureFlagsAdmin",
    props: panelProps(
      {},
      "Feature flags",
      "Boolean flags update the site instantly. Layout-bound flags re-fetch the page.",
      featureFlagsAdminLabels,
    ),
  },
});

export const adminAudiencesSpec = adminPanelSpec(["loadAudiences", "audiencesAdmin"], {
  loadAudiences: {
    type: "MountAction",
    props: specProps({ action: "loadAudiencesAdmin" }, {}),
  },
  audiencesAdmin: {
    type: "AudiencesAdmin",
    props: panelProps(
      {},
      audiencesAdminLabels.title,
      audiencesAdminLabels.description,
      audiencesAdminLabels,
    ),
  },
});

export const adminReplaySpec = adminPanelSpec(["replayAdmin"], {
  replayAdmin: {
    type: "SessionReplayAdmin",
    props: panelProps(
      {},
      "Session replay",
      "Playable recordings only. Select a session to watch it and inspect its details.",
      sessionReplayAdminLabels,
    ),
  },
});

export const adminTracesSpec = adminPanelSpec(["loadTraces", "tracesAdmin"], {
  loadTraces: {
    type: "MountAction",
    props: specProps({ action: "loadTracesAdmin" }, {}),
  },
  tracesAdmin: {
    type: "TracesAdmin",
    props: panelProps(
      {},
      "Traces",
      "Distributed traces captured from instrumented server requests.",
      tracesAdminLabels,
    ),
  },
});

export const adminAnalyticsSpec = adminPanelSpec(["loadAnalytics", "analyticsAdmin"], {
  loadAnalytics: {
    type: "MountAction",
    props: specProps({ action: "loadAnalyticsAdmin" }, {}),
  },
  analyticsAdmin: {
    type: "AnalyticsEventsAdmin",
    props: panelProps(
      {},
      "Analytics",
      "Browse tracked storefront events and summary counts by event type.",
      analyticsEventsAdminLabels,
    ),
  },
});

export const adminAccessSpec = adminPanelSpec(["loadAccess", "access"], {
  loadAccess: {
    type: "MountAction",
    // The access surface loads the scope lists and the staff roster in one action; all three tabs read from it.
    props: specProps({ action: "loadScopeAdmin" }, {}),
  },
  access: {
    type: "AccessAdmin",
    props: panelProps(
      {
        peopleHref: ACCESS_ROUTE_PATHS.people,
        teamsHref: ACCESS_ROUTE_PATHS.teams,
        folderAccessHref: ACCESS_ROUTE_PATHS.folderAccess,
      },
      accessAdminLabels.title,
      accessAdminLabels.description,
      accessAdminLabels,
    ),
    children: ["peopleTab", "teamsTab", "folderAccessTab"],
  },
  peopleTab: {
    type: "AccessTab",
    props: specProps({ tab: "people" }, {}),
    children: ["people"],
  },
  people: {
    type: "UsersAdminForm",
    props: panelProps(
      { scopeHref: ACCESS_ROUTE_PATHS.folderAccess },
      accessAdminLabels.peopleTabLabel,
      null,
      usersAdminLabels,
    ),
    children: [],
  },
  teamsTab: {
    type: "AccessTab",
    props: specProps({ tab: "teams" }, {}),
    children: ["teams"],
  },
  teams: {
    type: "ScopeAdminForm",
    props: panelProps(
      { section: "teams" },
      accessAdminLabels.teamsTabLabel,
      null,
      scopeAdminLabels,
    ),
    children: [],
  },
  folderAccessTab: {
    type: "AccessTab",
    props: specProps({ tab: "folder-access" }, {}),
    children: ["folderAccess"],
  },
  folderAccess: {
    type: "ScopeAdminForm",
    props: panelProps(
      { section: "folder-access" },
      accessAdminLabels.folderAccessTabLabel,
      null,
      scopeAdminLabels,
    ),
    children: [],
  },
});

/**
 * The caller's own account page (L59, ADMIN-ACCESS §5.3). Self-service: identity, role, the admin areas this session
 * may open, profile/password actions and two-factor authentication enrollment, all on one page. Registered at
 * `/admin/settings/account` with `adminRouteId: "account"`; `/admin/settings/security` is a compatibility alias to the
 * same layout. The standalone `/account/security` page remains for storefront account users.
 */
export const adminAccountSpec = adminPanelSpec(
  ["loadSecuritySession", "accountAdmin", "displayLanguage", "securityAdmin"],
  {
    loadSecuritySession: {
      type: "MountAction",
      props: specProps({ action: "loadAccountSecuritySession" }, {}),
    },
    accountAdmin: {
      type: "AccountAdminForm",
      props: panelProps(
        // "What you can open" is derived at render from the caller's server admin manifest.
        { areaItems: [], areas: {} },
        "My account",
        "Your identity, role, admin areas, display language, password and two-factor authentication.",
        adminAccountLabels,
      ),
    },
    displayLanguage: {
      type: "DisplayLanguageForm",
      props: panelProps(
        {},
        "Display language",
        "This changes only the language of the admin interface you see. It affects only your account and never changes the public site.",
        displayLanguageLabels,
      ),
    },
    securityAdmin: {
      type: "AccountSecurityForm",
      props: panelProps(
        { variant: "admin" },
        accountSecurityLabels.title,
        accountSecurityLabels.description,
        accountSecurityLabels,
      ),
    },
  },
);

export const adminAgentsSpec = adminPanelSpec(["loadAgents", "agentsAdmin"], {
  loadAgents: {
    type: "MountAction",
    props: specProps({ action: "loadAgentsAdmin" }, {}),
  },
  agentsAdmin: {
    type: "AgentsAdminForm",
    props: panelProps(
      {
        // F4 G7: the review and policy siblings are linked from this surface (they share its nav id).
        reviewPanelHref: "/admin/settings/agents/review",
        policyPanelHref: "/admin/settings/agents/policy",
      },
      "Agents",
      "Register agents with a catalogue type and open their runs. Token, rate and model limits live in AI & LLM settings.",
      agentsAdminLabels,
    ),
  },
});

/**
 * RFC §9.4 — the reviewer queue. One read (`GET /api/agents/reviews`) is already filtered by the viewer's
 * review/apply gates; an admin without a draft-kind permission still sees the request and has apply disabled.
 */
export const adminAgentReviewSpec = adminPanelSpec(["loadAgentReviewQueue", "agentReviewQueue"], {
  loadAgentReviewQueue: {
    type: "MountAction",
    props: specProps({ action: "loadAgentReviewQueue" }, {}),
  },
  agentReviewQueue: {
    type: "AgentReviewQueue",
    props: panelProps(
      {},
      agentReviewQueueLabels.title,
      agentReviewQueueLabels.description,
      agentReviewQueueLabels,
    ),
  },
});

/**
 * RFC §9.1 — the dedicated agent composer (`/admin/agents/create`). The component reads the agent type and
 * optional prompt from the URL and loads its own authority, so the panel mounts only its component.
 */
export const adminAgentCreateSpec = adminPanelSpec(["agentCreateComposer"], {
  agentCreateComposer: {
    type: "AgentCreateComposer",
    props: panelProps(
      {},
      agentCreateLabels.title,
      agentCreateLabels.description,
      agentCreateLabels,
    ),
  },
});

/**
 * RFC §9.2/§9.3 — the dedicated run workspace (`/admin/agents/runs/:runId`): timeline, grouped effect approvals,
 * grouped draft review/apply and request-review state. The component reads the run id from the URL.
 */
export const adminAgentRunSpec = adminPanelSpec(["agentRunWorkspace"], {
  agentRunWorkspace: {
    type: "AgentRunWorkspace",
    props: panelProps(
      {},
      agentRunWorkspaceLabels.title,
      agentRunWorkspaceLabels.description,
      agentRunWorkspaceLabels,
    ),
  },
});

/** F4 D6 — the per-agent policy and kill-switch panel (L37), spec-driven like every other admin surface. */
export const adminAgentPolicySpec = adminPanelSpec(["loadAgentPolicy", "agentPolicyForm"], {
  loadAgentPolicy: {
    type: "MountAction",
    props: specProps({ action: "loadAgentPolicy" }, {}),
  },
  agentPolicyForm: {
    type: "AgentPolicyForm",
    props: panelProps(
      {},
      agentPolicyAdminLabels.title,
      agentPolicyAdminLabels.description,
      agentPolicyAdminLabels,
    ),
  },
});

export const accountSecuritySpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: specProps(
        { layout: "centered" },
        { brandTitle: "Account security", brandSubtitle: "Protect your account" },
      ),
      children: ["loadSession", "security"],
    },
    loadSession: {
      type: "MountAction",
      props: specProps({ action: "loadAccountSecuritySession" }, {}),
    },
    security: {
      type: "AccountSecurityForm",
      props: panelProps(
        { variant: "standalone" },
        accountSecurityLabels.title,
        accountSecurityLabels.description,
        accountSecurityLabels,
      ),
    },
  },
};

export const accountCommunicationPrefsSpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: specProps(
        { layout: "centered" },
        { brandTitle: "Preferences", brandSubtitle: "How we contact you" },
      ),
      children: ["loadPrefs", "prefs"],
    },
    loadPrefs: {
      type: "MountAction",
      props: specProps({ action: "loadNotificationPreferences" }, {}),
    },
    prefs: {
      type: "AccountNotificationPrefsForm",
      props: specProps({}, accountCommunicationPrefsLabels),
    },
  },
};

export const accountNotificationsSpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: specProps(
        { layout: "centered" },
        { brandTitle: "Notifications", brandSubtitle: "Your account messages" },
      ),
      children: ["loadInbox", "inbox"],
    },
    loadInbox: {
      type: "MountAction",
      props: specProps({ action: "loadAccountInbox" }, {}),
    },
    inbox: {
      type: "AccountNotificationsInbox",
      props: specProps({}, accountNotificationsLabels),
    },
  },
};

export const adminContentSpec = adminPanelSpec(["contentAdmin"], {
  contentAdmin: {
    type: "ContentEntryAdmin",
    props: panelProps(
      { locale: "en-US" },
      "Content entries",
      "Find, edit and publish content across your site.",
      contentAdminLabels,
    ),
  },
});

export const adminLayoutSpec = adminPanelSpec(["layoutAdmin"], {
  layoutAdmin: {
    type: "LayoutEntryAdmin",
    props: panelProps(
      { segment: "" },
      "Layouts",
      "Presentation templates that render routes, with segment variants and publish state.",
      layoutAdminLabels,
    ),
  },
});

export const adminHomeSpec = adminPanelSpec(
  ["loadOverview", "loadAgentLauncher", "agentLauncher", "home"],
  {
    loadOverview: {
      type: "MountAction",
      props: specProps({ action: "loadAdminOverview" }, {}),
    },
    // RFC §9.0: the launcher sits above "What needs attention". The component carries its own heading copy (not
    // `title`) so the panel chrome below still resolves to the Dashboard title.
    loadAgentLauncher: {
      type: "MountAction",
      props: specProps({ action: "loadAgentLauncher" }, {}),
    },
    agentLauncher: {
      type: "AgentLauncher",
      props: specProps({}, agentLauncherLabels),
    },
    home: {
      type: "AdminHome",
      props: specProps(
        {},
        {
          title: "Dashboard",
          description: "What needs your attention right now, and what happened recently.",
          ...adminOverviewLabels,
        },
      ),
    },
  },
);

export const adminRoutesSpec = adminPanelSpec(["pagesAdmin"], {
  pagesAdmin: {
    type: "PageEntryAdmin",
    props: panelProps(
      {},
      "Routes",
      "Public paths and locales, each rendered by a layout and an optional content entry.",
      pageEntryAdminLabels,
    ),
  },
});

export const adminPlatformSpec = adminPanelSpec(
  ["loadPlatformTenants", "loadSchedules", "platformTenants", "schedules"],
  {
    loadPlatformTenants: {
      type: "MountAction",
      props: specProps({ action: "loadPlatformTenants" }, {}),
    },
    loadSchedules: {
      type: "MountAction",
      props: specProps({ action: "loadSchedules" }, {}),
    },
    platformTenants: {
      type: "PlatformTenantsAdmin",
      props: panelProps(
        {},
        platformTenantsAdminLabels.title,
        platformTenantsAdminLabels.description,
        platformTenantsAdminLabels,
      ),
    },
    schedules: {
      type: "SchedulesAdmin",
      props: panelProps(
        {},
        schedulesAdminLabels.title,
        schedulesAdminLabels.description,
        schedulesAdminLabels,
      ),
    },
  },
);

/**
 * Platform-only tenant onboarding (`/admin/platform/onboarding`).
 *
 * The only platform create path: it requires an explicit default site language, and the platform
 * console's tenant list links here instead of carrying an inline slug form. The create action returns
 * `{orgId, state, steps, invite?}`; this panel shows that result and links to the tenant's Languages
 * disclosure (`/admin/platform?tenant=<orgId>`).
 */
export const adminPlatformOnboardingSpec = adminPanelSpec(["platformOnboarding"], {
  platformOnboarding: {
    type: "PlatformTenantOnboarding",
    props: panelProps(
      {},
      platformOnboardingLabels.title,
      platformOnboardingLabels.description,
      platformOnboardingLabels,
    ),
  },
});

/**
 * Platform-only `Platform LLM` console (`/admin/platform/llm`, LLM RFC §10).
 *
 * A separate panel from the tenants/schedules console so the `platform:llm_manage` capability gates
 * exactly this surface; the route is seeded in `admin-registry-seed-data.ts` with the same permission.
 */
export const adminPlatformLlmSpec = adminPanelSpec(["loadPlatformLlm", "platformLlm"], {
  loadPlatformLlm: {
    type: "MountAction",
    props: specProps({ action: "loadPlatformLlm" }, {}),
  },
  platformLlm: {
    type: "PlatformLlmAdmin",
    props: panelProps(
      {},
      platformLlmAdminLabels.title,
      platformLlmAdminLabels.description,
      platformLlmAdminLabels,
    ),
  },
});

/**
 * Fallback layout for the permission projection (RFC decision 19).
 *
 * The server resolves this template when every element of the requested layout was projected out, so the caller sees
 * an honest "no access" panel inside the normal shell instead of an empty page. Copy lives here, not in the component.
 */
export const noAccessSpec = adminPanelSpec(["noAccess"], {
  noAccess: {
    type: "NoAccessPanel",
    props: specProps(
      {},
      {
        title: "This panel is not available",
        description:
          "It may require a permission your account does not have, or an extension this store has not enabled.",
        hint: "Ask an administrator for access, or go back to your dashboard.",
      },
    ),
  },
});

export const adminFormsSpec = adminPanelSpec(["loadForms", "formsAdmin"], {
  loadForms: {
    type: "MountAction",
    props: specProps({ action: "loadFormsAdmin" }, {}),
  },
  formsAdmin: {
    type: "FormsAdmin",
    props: panelProps(
      {},
      "Forms",
      "Author a form, publish it, and read what came back. A published form keeps its own field contract, so editing it never reinterprets an answer that was already given.",
      formsAdminLabels,
    ),
  },
});

/** Copy for the site-domain panel, shared by the tenant page and the platform override. */
export const adminSiteDomainSpec = adminPanelSpec(["siteDomain"], {
  siteDomain: {
    type: "SiteDomainForm",
    props: panelProps({}, siteDomainLabels.title, siteDomainLabels.description, siteDomainLabels),
  },
});

export const adminSiteLocalesSpec = adminPanelSpec(["siteLocales"], {
  siteLocales: {
    type: "SiteLocalesForm",
    props: panelProps(
      {},
      siteLocalesLabels.title,
      siteLocalesLabels.description,
      siteLocalesLabels,
    ),
  },
});

/**
 * Platform console personal account page (`/admin/platform/account`).
 *
 * The page is intentionally a container for personal account cards. `AccountPage` supplies the
 * title/description props that the shell renders as page chrome ("My account") and lays out its
 * children; the display-language card is the first card, and later account settings can be added
 * as siblings without changing the page title or nav entry.
 * Language preference is self-only; the platform route is platform-surface/`READ_PLATFORM`, so it
 * never appears in a tenant manifest.
 */
export const adminPlatformAccountSpec = adminPanelSpec(["accountPage"], {
  accountPage: {
    type: "AccountPage",
    props: panelProps(
      {},
      "My account",
      "Your personal account settings for the platform console.",
      {},
    ),
    children: ["displayLanguage"],
  },
  displayLanguage: {
    type: "DisplayLanguageForm",
    props: panelProps(
      {},
      "Display language",
      "This changes only the language of the platform console interface you see. It affects only your account and never changes any tenant site.",
      displayLanguageLabels,
    ),
  },
});

/**
 * Platform admin fallback language setting (`/admin/platform/language-fallback`).
 *
 * A platform-admin setting, not a tenant setting: it selects one seeded admin pack as the fallback
 * for admin labels on both admin surfaces and never applies to site content.
 */
export const adminPlatformLanguageSettingsSpec = adminPanelSpec(["platformLanguage"], {
  platformLanguage: {
    type: "PlatformAdminFallbackForm",
    props: panelProps(
      {},
      "Admin fallback language",
      "The fallback language for admin UI labels on both admin surfaces. It never changes site content, site defaults or tenant languages.",
      platformAdminFallbackLabels,
    ),
  },
});

export const adminWorkflowsSpec = adminPanelSpec(["loadWorkflows", "workflowsAdmin"], {
  loadWorkflows: {
    type: "MountAction",
    props: specProps({ action: "loadWorkflowsAdmin" }, {}),
  },
  workflowsAdmin: {
    type: "WorkflowsAdmin",
    props: panelProps(
      {},
      workflowsAdminLabels.title,
      workflowsAdminLabels.description,
      workflowsAdminLabels,
    ),
  },
});

export const adminWorkflowsEditorSpec = adminPanelSpec(["workflowEditor"], {
  workflowEditor: {
    type: "WorkflowEditorAdmin",
    props: panelProps(
      {},
      workflowsAdminLabels.title,
      workflowsAdminLabels.description,
      workflowsAdminLabels,
    ),
  },
});

/**
 * Public form page — the canonical `/f/<slug>` URL. A standalone surface (no admin shell): the operator shares this
 * link, embeds it, or points a QR at it, and `FormBlock` resolves the form from the last path segment.
 */
export const formPageSpec = {
  root: "page",
  elements: {
    page: {
      type: "StackBase",
      props: specProps({ direction: "column", gap: 24, align: "stretch" }, {}),
      children: ["form"],
    },
    form: {
      type: "FormBlock",
      // `honeypotName: null` is the component's documented "use the built-in name" (`FormBlock` falls back to
      // `__hp`); the prop is required, so the seed states it rather than leaving the catalogue unvalidatable.
      props: specProps({ slugFromPath: true, formSlug: null, honeypotName: null }, formPageLabels),
    },
  },
};
