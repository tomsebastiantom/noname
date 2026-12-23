import type { LlmProviderKind, LlmScope } from "@noname/contracts";
import { llmError } from "./errors";

/**
 * Provider base-URL validation (SSRF hardening for server-side endpoint tests / model listing).
 *
 * A provider row is either **platform-scoped** (configured by a trusted platform operator; an
 * http/private base URL is allowed so a self-hosted LiteLLM/OpenRouter gateway on the cluster can be
 * used) or **org-scoped** (configured by a tenant admin; the server will call it with the tenant's
 * key). An org-scoped provider therefore must be a public `https` endpoint:
 *
 * - scheme must be `https:`;
 * - embedded credentials (`user:pass@`) are rejected in every scope;
 * - loopback / private / link-local / metadata / reserved hosts and IPs are rejected, including
 *   IPv6 (`::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, IPv4-mapped forms, …) and numeric IPv4
 *   shorthands (WHATWG URL normalises them, so the check runs on `url.hostname`);
 * - internal/metadata hostnames (`localhost`, `*.localhost`, `*.local`, `*.internal`, `metadata`,
 *   `instance-data`) are rejected.
 *
 * These rules are enforced when a provider is created/updated AND again at fetch time in
 * `adapters/provider-client.ts`; the endpoint client also sends `redirect: "manual"` so a redirect
 * can never move the server-side request to an unvalidated address.
 */

export type ProviderUrlScope = LlmScope;

const METADATA_HOSTNAMES = new Set([
  "metadata",
  "instance-data",
  "metadata.google.internal",
  "metadata.azure.com",
  "metadata.tencentyun.com",
]);

function ipv4Octets(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map((part) => Number(part));
  return octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? octets : null;
}

function isBlockedIpv4(octets: readonly number[]): boolean {
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast (224/4) + reserved (240/4) + broadcast
  return false;
}

/** Expand an IPv6 literal (brackets already stripped) to 8 16-bit groups; null when malformed. */
function ipv6Groups(host: string): number[] | null {
  if (!host.includes(":")) return null;
  let text = host;
  // Embedded dotted IPv4 suffix (e.g. ::ffff:127.0.0.1) becomes two hextets.
  const ipv4Suffix = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (ipv4Suffix) {
    const octets = ipv4Octets(ipv4Suffix[1]!);
    if (!octets) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    text = `${text.slice(0, -ipv4Suffix[1]!.length)}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const groups = part.split(":");
    const parsed: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      parsed.push(Number.parseInt(group, 16));
    }
    return parsed;
  };
  const head = parse(halves[0] ?? "");
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parse(halves[1] ?? "");
  if (!tail) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

function isBlockedIpv6(groups: readonly number[]): boolean {
  const g = groups as [number, number, number, number, number, number, number, number];
  const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  if (allZeroPrefix) {
    // :: (unspecified), ::1 (loopback), IPv4-compatible ::a.b.c.d, IPv4-mapped ::ffff:a.b.c.d
    if (g[5] === 0 && g[6] === 0 && g[7] === 0) return true;
    if (g[5] === 0 && g[6] === 0 && g[7] === 1) return true;
    if (g[5] === 0xffff) {
      return isBlockedIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
    }
    return isBlockedIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
  }
  const first = g[0];
  if ((first & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((first & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
  if ((first & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (first === 0x2001 && g[1] === 0x0db8) return true; // documentation 2001:db8::/32
  if (first === 0x0064 && g[1] === 0xff9b) return true; // NAT64 64:ff9b::/96
  return false;
}

/**
 * Why an org-scoped provider host is not allowed, or null when it is a public destination.
 * Exported for the SSRF truth-table tests.
 */
export function orgProviderHostViolation(rawHostname: string): string | null {
  const host = rawHostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return "empty host";
  if (host.includes("%")) return "IPv6 zone identifiers are not allowed";
  const bracketed = host.startsWith("[") && host.endsWith("]");
  const bare = bracketed ? host.slice(1, -1) : host;

  // IPv6 literal.
  if (bare.includes(":")) {
    const groups = ipv6Groups(bare);
    if (!groups) return "malformed IPv6 address";
    return isBlockedIpv6(groups) ? "private, loopback, link-local or metadata IPv6 address" : null;
  }
  // IPv4 literal (WHATWG URL already normalises numeric shorthands to dotted-quad).
  const octets = ipv4Octets(bare);
  if (octets) {
    return isBlockedIpv4(octets) ? "private, loopback, link-local or metadata IPv4 address" : null;
  }
  // Hostname forms.
  if (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".home.arpa") ||
    METADATA_HOSTNAMES.has(bare)
  ) {
    return "loopback, internal or metadata hostname";
  }
  return null;
}

function invalidBaseUrl(message: string, details: Record<string, unknown> = {}): never {
  throw llmError("LLM_CREDENTIAL_INVALID", message, { field: "baseUrl", ...details });
}

function parseProviderUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalidBaseUrl("provider baseUrl must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return invalidBaseUrl("provider baseUrl must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    return invalidBaseUrl("provider baseUrl must not embed credentials");
  }
  if (url.search !== "" || url.hash !== "") {
    return invalidBaseUrl("provider baseUrl must not carry a query string or fragment");
  }
  return url;
}

/**
 * Validate a provider base URL for its scope and return the normalised value (no trailing slash).
 * `openai_compatible` requires a base URL; `anthropic` may omit it (SDK public default).
 */
export function normalizeProviderBaseUrl(
  kind: LlmProviderKind,
  baseUrl: string | null | undefined,
  scope: ProviderUrlScope,
): string | null {
  const raw = baseUrl?.trim() ?? "";
  if (raw === "") {
    if (kind === "openai_compatible") {
      return invalidBaseUrl("An openai_compatible provider requires a baseUrl");
    }
    return null;
  }
  const url = parseProviderUrl(raw);
  if (scope === "org") {
    if (url.protocol !== "https:") {
      return invalidBaseUrl("An org-scoped provider requires an https baseUrl");
    }
    const violation = orgProviderHostViolation(url.hostname);
    if (violation) {
      return invalidBaseUrl(`An org-scoped provider baseUrl is not allowed (${violation})`, {
        reason: violation,
      });
    }
  }
  return url.toString().replace(/\/$/, "");
}

/**
 * Fetch-time re-validation (defense in depth: covers rows written before the create/update check).
 * Throws the same typed `LLM_CREDENTIAL_INVALID` when the URL is not allowed for its scope.
 */
export function assertProviderBaseUrlAllowed(
  kind: LlmProviderKind,
  baseUrl: string | null,
  scope: ProviderUrlScope,
): void {
  normalizeProviderBaseUrl(kind, baseUrl, scope);
}
