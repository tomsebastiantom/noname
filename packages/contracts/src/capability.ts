/** The single HTTP shape for capability invocation: `POST /api/capabilities/:capability`. */
export const CAPABILITY_ROUTE_PREFIX = "/api/capabilities";

export function capabilityPath(name: string): string {
  return `${CAPABILITY_ROUTE_PREFIX}/${encodeURIComponent(name)}`;
}
