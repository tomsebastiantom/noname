import type { ZitadelRoleGrant } from "@noname/auth";

export interface EdgeContext {
  /** The verified token's home org (the `org` claim). Not the request's acting org: host/path wins. */
  orgId: string;
  userId: string;
  /**
   * Project-role grants from the verified token: role key plus the organizations it was granted in
   * (`{ roleKey, grantOrgIds }`). The proxy filters this to the request's acting org before minting
   * the assertion (D-005); unfiltered role names must never cross the boundary.
   */
  roleGrants: ZitadelRoleGrant[];
}

export interface Env {
  KV: KVNamespace;
  R2: R2Bucket;
  API_ORIGIN: string;
  ZITADEL_ISSUER: string;
  ZITADEL_CLIENT_ID: string;
  ZITADEL_PROJECT_ID?: string;
  ZITADEL_PLATFORM_PROJECT_ID?: string;
  // The edge deliberately has no ZITADEL_ALLOW_PROJECT_ID_FALLBACK: it has no NODE_ENV production fence to
  // gate it on, so it must never scan every project-role claim. See `parseToken` in auth.ts (D-001c).
  WORKER_SERVER_SECRET: string;
  /**
   * Encrypted session cookie keyring, JSON `{current:{kid,key},previous?:{kid,key}}` with base64 32-byte AES-256
   * keys. A secret: `wrangler secret put SESSION_COOKIE_KEYS`, never a committed `[vars]` value. Must equal the
   * API origin's keyring so the origin can create the cookie and the edge can decrypt/re-encrypt it.
   */
  SESSION_COOKIE_KEYS: string;
  /** Optional exact admin origin allowed for credentialed CORS, in addition to the request's own public origin. */
  ADMIN_ORIGIN?: string;
  /** Refresh the access token when it is within this many seconds of expiry (default 120). */
  SESSION_REFRESH_LEEWAY_SECONDS?: string;
  /** Persist an idle-deadline slide at most this often (default 300 seconds). */
  SESSION_TOUCH_INTERVAL_SECONDS?: string;
  /**
   * Deadline for auth-flow calls into the origin (`POST /api/auth/:siteId/login`, MFA, password reset,
   * registration). The origin runs several sequential ZITADEL session calls, and ZITADEL intentionally
   * delays a failed password for up to 10 seconds; the generic 10-second edge budget aborts both slow
   * successes and the intentional failure response. A positive number of milliseconds; Wrangler vars
   * are strings. Defaults to `HTTP_BUDGETS.authFlow` and is capped at 60 seconds.
   */
  AUTH_FLOW_UPSTREAM_TIMEOUT_MS?: string;
  /**
   * Deadline for the agent run's slow mutating actions (`POST /api/agents/runs/:runId/drafts/apply`
   * and `/publish-page`). The first apply/publish of a run can spend longer than the generic
   * 10-second origin budget (audit chain + published-document writes), and a 503 that outruns the
   * write leaves the operator staring at stale state until Refresh (D-028). Defaults to 30 seconds,
   * bounded 15–60 seconds. Wrangler vars are strings.
   */
  AGENT_WRITE_UPSTREAM_TIMEOUT_MS?: string;
  /**
   * Deadline for synchronous LLM provider probes (credential create/rotate validation, test and
   * model preview). D-043 can make up to two provider calls on these paths, each bounded at 15 s
   * on the server. Defaults to 45 seconds, bounded 30-60 seconds. Wrangler vars are strings.
   * The durable async model-refresh POST is not a probe and keeps the generic edge budget.
   */
  LLM_PROBE_UPSTREAM_TIMEOUT_MS?: string;
  /** Reported by /health so an incident can name the deployment (WRK-10). */
  EDGE_BUILD_ID?: string;
  /**
   * Stage 2 identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md). When all five are present the
   * edge mints a 60-second Ed25519 assertion per request and publishes the public key at `/.well-known/jwks.json`.
   * Absent → the edge falls back to the HMAC identity headers (local dev).
   */
  EDGE_ASSERTION_PRIVATE_KEY?: string;
  EDGE_ASSERTION_PUBLIC_KEY?: string;
  EDGE_ASSERTION_KID?: string;
  EDGE_ASSERTION_ISSUER?: string;
  EDGE_ASSERTION_AUDIENCE?: string;
}
