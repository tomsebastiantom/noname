/**
 * Is this page served from a developer machine?
 *
 * One definition, because a local host changes behaviour (session-replay sampling) and two copies would drift.
 *
 * It is **not** used to vary user-facing copy: a store's visitors must never be shown a dev port, a seed command
 * or a demo credential, so no bundle string is conditioned on this. Tooling guidance lives in the dev tooling and
 * the docs.
 */
export function isLocalDevHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1";
}
