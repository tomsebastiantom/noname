/**
 * Is this page served from a developer machine?
 *
 * One definition, because two things already ask the question: session-replay sampling and whether a
 * user-facing error may contain local dev instructions ("run pnpm dev:stack"). A second copy drifts and
 * then one of them ships dev copy to production.
 */
export function isLocalDevHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1";
}
