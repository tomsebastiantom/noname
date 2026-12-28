import type { CommsProviderName } from "@noname/contracts";
import type { MissingLocalePolicy } from "@noname/documents";
import type { MediaRef } from "../refs";

export interface TenantSeoConfig {
  metaTitleTemplate?: string;
  metaDescription?: string;
  ogImage?: MediaRef;
  twitterCard?: string;
  canonicalDomain?: string;
}

/** Comms gate rollout mode (RFC-COMMS-001 §6.5): observe records what would be blocked, enforce blocks. */
export type CommsGateMode = "observe" | "enforce";

/** Recorded only after a test email was accepted by the saved provider. */
export interface TenantCommsVerification {
  verifiedAt: string;
  result: "sent" | "queued";
  /** Non-secret hash of the effective sending configuration that was tested. */
  fingerprint?: string;
}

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
  /** Enabled site locales. Empty when none has been configured — never synthesised on read. */
  locales: string[];
  /**
   * The explicit default site locale, or `null` when none is configured. Public serving refuses a
   * tenant with no explicit default; the read never invents one.
   */
  defaultLocale: string | null;
  /** Missing localized route behavior; absent on old rows means the platform default (`not_found`). */
  missingLocalePolicy?: MissingLocalePolicy;
  seo: TenantSeoConfig;
  integrations: TenantIntegrations;
  /**
   * Last successful test-email verification, written through its own targeted upsert (not the
   * comms-settings save) so a concurrent save/test cannot overwrite each other's fields.
   */
  commsVerification?: TenantCommsVerification | null;
  auth: TenantAuthConfig;
  branding: TenantBrandingConfig;
  /**
   * Per-agent-type policy, keyed by the catalogue type (F4 D5).
   *
   * It lives in this document's jsonb rather than in columns on `registered_agents`, so F4 needs **no migration**: a
   * policy is a property of the agent *shape*, the tenant owns it, and the resolver merges it field by field over
   * the default action ceiling. Only `actionsPerRun` remains: token/rate/concurrency/model limits are owned by the
   * `llm` policy, and stored dev documents with the old limit fields are ignored/reset.
   */
  agentPolicies?: {
    [agentType: string]: {
      actionsPerRun?: number;
    };
  } | null;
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
