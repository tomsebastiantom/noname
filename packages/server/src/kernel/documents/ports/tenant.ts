import type { AgentRuntimePolicy, CommsProviderName } from "@noname/contracts";
import type { MissingLocalePolicy } from "@noname/documents";
import type { MediaRef } from "../refs";

export interface TenantSeoConfig {
  metaTitleTemplate?: string;
  metaDescription?: string;
  ogImage?: MediaRef;
  twitterCard?: string;
  canonicalDomain?: string;
}

export interface TenantLlmIntegration {
  provider?: "openai" | "anthropic";
  allowPlatformFallback?: boolean;
}

/** Comms gate rollout mode (RFC-COMMS-001 §6.5): observe records what would be blocked, enforce blocks. */
export type CommsGateMode = "observe" | "enforce";

export interface TenantCommsIntegration {
  emailProvider?: CommsProviderName;
  fromEmail?: string;
  fromName?: string;
  /** Mailgun verified sending domain (e.g. mg.example.com). Not a secret. */
  mailgunDomain?: string;
  /**
   * Rollout mode for the consent/fatigue gate. It was read via an `unknown` cast while this type did not
   * declare it — the writer type was narrower than every reader.
   */
  gateMode?: CommsGateMode;
}

export interface TenantOAuthConnection {
  connectionId: string;
}

export interface TenantIntegrations {
  googleAnalyticsId?: string | null;
  facebookPixelId?: string | null;
  hotjarId?: string | null;
  tiktokPixelId?: string | null;
  llm?: TenantLlmIntegration;
  comms?: TenantCommsIntegration;
  /** Nango OAuth pointers keyed by integration unique_key — tokens stay in Nango. */
  nango?: Record<string, TenantOAuthConnection>;
}

export type TeamMemberRole = "admin" | "editor";

export interface TenantLoginConfig {
  layout?: "centered" | "split";
  title?: string | null;
  subtitle?: string | null;
  /**
   * Per-store wording for sign-in failures, keyed by the code the client classifies (`refused`, `sessionExpired`,
   * `unreachable`, `generic`). Absent or `null` keeps the shipped sentence; a store edits words, never logic.
   */
  errors?: TenantLoginErrorCopy | null;
}

export type TenantLoginErrorCopy = {
  [K in "refused" | "sessionExpired" | "unreachable" | "generic"]?: string | null;
};

export interface TenantAuthConfig {
  providers: string[];
  idpIds: Record<string, string>;
  allowPassword: boolean;
  allowSignUp?: boolean;
  allowPasswordReset?: boolean;
  requireMfaForAdmin?: boolean;
  /**
   * Tenant-wide avatar exposure (RFC-AVATAR-STORAGE-AND-DELIVERY D11–D13): `team` (default) requires a signed-in
   * member of this store; `public` serves the same read route without auth and with a public cache. It is a route
   * policy stored with the login config, never a bucket/public-object setting.
   *
   * Required on the **normalized** config (`normalizeAuthConfig` always fills it), optional in the stored JSON.
   */
  avatarVisibility: "team" | "public";
  providerLabels?: Record<string, string>;
  /** Media refs — same shape as content `icon` / SEO `ogImage` fields. URLs resolved at read time. */
  providerIconAssets?: Record<string, MediaRef>;
  /** Login-page copy/layout; branding values are separate (see `TenantBrandingConfig`). */
  login?: TenantLoginConfig;
}

export interface TenantBrandingConfig {
  displayName?: string | null;
  brandSubtitle?: string | null;
  logoUrl?: string | null;
  footerText?: string | null;
}

export interface TenantSettingsDTO {
  id: string;
  orgId: string;
  slug: string | null;
  locales: string[];
  defaultLocale: string;
  /** Missing localized route behavior; absent on old rows means the platform default (`not_found`). */
  missingLocalePolicy?: MissingLocalePolicy;
  seo: TenantSeoConfig;
  integrations: TenantIntegrations;
  auth: TenantAuthConfig;
  branding: TenantBrandingConfig;
  /**
   * The tenant's agent spend policy (SRV-EX-09). Null means "use the platform defaults"; a partial object overrides field by field, so a tenant can raise its budget
   * without also restating its run ceiling.
   */
  agentBudget?: {
    runCeiling?: number;
    monthlyBudget?: number;
    warnAtPercent?: number;
    inflightOnExhaustion?: "stop" | "finish";
  } | null;
  /**
   * Per-agent-type policy, keyed by the catalogue type (F4 D5).
   *
   * It lives in this document's jsonb rather than in columns on `registered_agents`, so F4 needs **no migration**: a
   * policy is a property of the agent *shape*, the tenant owns it, and the resolver merges it field by field over
   * `agentBudget` (so naming only `runsPerMinute` does not silently drop the run ceiling).
   */
  agentPolicies?: {
    [agentType: string]: {
      runCeiling?: number;
      monthlyBudget?: number;
      actionsPerRun?: number;
      runsPerMinute?: number;
      maxConcurrentRuns?: number;
      burst?: number;
      allowedModels?: string[];
      allowedProviders?: string[];
    };
  } | null;
  /**
   * AR-F1: the tenant's org-wide runtime limits and optional per-channel overrides, stored in the same
   * `tenant_settings` jsonb as the budget (no migration, one read path). Resolved with the per-agent
   * `agentPolicies` runtime fields and the deployment's enterprise override by the runtime policy resolver.
   */
  agentRuntimePolicy?: AgentRuntimePolicy | null;
  /**
   * Enabled first-party extension bundles (e.g. "commerce"). This is tenant configuration, not a
   * deployment artifact: the client mounts these at boot and the server uses them for extension
   * dispatch. It replaced the Redis-stored catalog manifest (`extensions` field) on 2026-11-28 —
   * see docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md.
   */
  extensions: string[];
  /**
   * The tenant's own Module-Federation remote entry (custom component catalog), written by the catalog
   * build worker. It is the fallback when no release pointer projects a `client_bundle`; releases win.
   * Not client-writable: the PUT route never accepts it.
   */
  /**
   * Publishable key (`pk_test_*` / `pk_live_*`) for anonymous storefront
   * access. Public by design (sent by browsers) — capability is limited
   * server-side per explicit public path. Null until issued.
   * See PUBLIC-ACCESS-MODEL.md. Generic: not commerce/store-coupled.
   */
  publishableKey: string | null;
}

// ---------------------------------------------------------------------------
// CONTENT type — authored business data.
// ---------------------------------------------------------------------------
