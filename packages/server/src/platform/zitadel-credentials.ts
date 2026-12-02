/**
 * The ZITADEL credentials this process reads, in one place (SRV-ID-11).
 *
 * Four call sites each did `process.env.X?.trim()` and decided separately what an empty value meant — an empty string, `undefined`, or a
 * throw. The values are not secrets at rest (the PAT is, and it is only read here), so the defect was duplication, not exposure: a rename or a
 * new deployment shape had four edits and four chances to miss one.
 *
 * Functions rather than constants: a test that stubs the environment per case must see the stub, and a process that rotates the PAT should
 * not have to be restarted to be believed.
 */

/** Instance-level admin PAT, or null when it is absent/blank — callers decide whether that is fatal. */
export function zitadelAdminPat(): string | null {
  const value = process.env.ZITADEL_ADMIN_PAT?.trim();
  return value ? value : null;
}

/** The identifiers this API accepts as its own audience: client id, project id, and platform project id. */
export function zitadelAcceptableAudiences(): string[] {
  return [
    process.env.ZITADEL_CLIENT_ID,
    process.env.ZITADEL_PROJECT_ID,
    process.env.ZITADEL_PLATFORM_PROJECT_ID,
  ]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
}

/** The audience list, or undefined when nothing is configured (the verifier then accepts the issuer's own audience). */
export function zitadelAudienceOverride(): string[] | undefined {
  const ids = zitadelAcceptableAudiences();
  return ids.length > 0 ? ids : undefined;
}

/** Tenant project id, or null when absent — provisioning fails closed on it. */
export function zitadelProjectId(): string | null {
  const value = process.env.ZITADEL_PROJECT_ID?.trim();
  return value ? value : null;
}
