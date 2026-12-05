export interface EdgeContext {
  orgId: string;
  userId: string;
  role: string;
  roles?: string[];
  /**
   * Declared vertical role keys from the verified token (`commerce:operator`), kept apart from `roles`
   * because a vertical key is not a platform role (D-001c). The origin projects vertical surfaces from
   * these keys, so the assertion must carry them; a kernel consumer must never read this field.
   */
  verticalRoles?: string[];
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
