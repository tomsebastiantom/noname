/**
 * Server-owned deployment metadata. Occurrences, issue rows and (for L164) spans all stamp the
 * process release/environment from here; browser-supplied release metadata is never trusted.
 */
export function serverRelease(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DEPLOYMENT_RELEASE?.trim();
  return configured ? configured.slice(0, 128) : "dev";
}

export function serverEnvironment(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.NODE_ENV?.trim();
  return configured ? configured.slice(0, 64) : "development";
}
