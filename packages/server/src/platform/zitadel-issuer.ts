const DEFAULT_ZITADEL_ISSUER = "http://localhost:8080";

/**
 * The ZITADEL issuer URL decision — one implementation, no literals anywhere else (debt F3).
 *
 * This lives in `shared/` rather than under `domains/auth/adapters/` because every layer needs the
 * same env-derived URL; owning it in an adapter forced other domains, the composition root and
 * `shared/agent-userinfo` to deep-import an auth internal. It remains a single owner.
 */
export function zitadelIssuer(): string {
  const configured = process.env.ZITADEL_ISSUER?.trim();
  return configured || DEFAULT_ZITADEL_ISSUER;
}
