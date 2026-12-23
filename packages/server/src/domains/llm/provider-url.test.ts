import { describe, expect, it } from "vitest";
import { isLlmError } from "./errors";
import { normalizeProviderBaseUrl, orgProviderHostViolation } from "./provider-url";

/**
 * SSRF hardening for provider base URLs (review P1-7).
 *
 * Org-scoped providers are tenant-configured and called server-side with the tenant's key: they must
 * be public https endpoints (no loopback/private/link-local/metadata/IPv6-equivalent targets, no
 * embedded credentials). Platform-scoped providers are trusted operator config and may use http or
 * private hosts for self-hosted gateways, but never embedded credentials.
 */

function reasonFor(
  kind: "openai_compatible" | "anthropic",
  baseUrl: string | null,
  scope: "org" | "platform",
): string | undefined {
  try {
    normalizeProviderBaseUrl(kind, baseUrl, scope);
    return undefined;
  } catch (cause) {
    return isLlmError(cause) ? cause.code : String(cause);
  }
}

describe("org-scoped provider base URLs are public https only", () => {
  it("allows a public https base URL and normalises the trailing slash", () => {
    expect(
      normalizeProviderBaseUrl("openai_compatible", "https://api.example.com/v1/", "org"),
    ).toBe("https://api.example.com/v1");
    expect(normalizeProviderBaseUrl("anthropic", "https://api.anthropic.com", "org")).toBe(
      "https://api.anthropic.com",
    );
    expect(normalizeProviderBaseUrl("anthropic", null, "org")).toBeNull();
  });

  it.each([
    ["http scheme", "http://api.example.com/v1"],
    ["loopback hostname", "https://localhost/v1"],
    ["subdomain loopback", "https://api.localhost/v1"],
    ["loopback IPv4", "https://127.0.0.1/v1"],
    ["loopback IPv4 shorthand normalised by URL", "https://2130706433/v1"],
    ["private 10/8", "https://10.0.0.5/v1"],
    ["private 172.16/12", "https://172.20.1.1/v1"],
    ["private 192.168/16", "https://192.168.1.10/v1"],
    ["CGNAT 100.64/10", "https://100.64.0.1/v1"],
    ["link-local / metadata 169.254.169.254", "https://169.254.169.254/latest/meta-data"],
    ["unspecified 0.0.0.0", "https://0.0.0.0/v1"],
    ["multicast", "https://224.0.0.1/v1"],
    ["IPv6 loopback", "https://[::1]/v1"],
    ["IPv6 unspecified", "https://[::]/v1"],
    ["IPv6 unique local", "https://[fd00::1]/v1"],
    ["IPv6 link-local", "https://[fe80::1]/v1"],
    ["IPv6 multicast", "https://[ff02::1]/v1"],
    ["IPv4-mapped IPv6 loopback", "https://[::ffff:127.0.0.1]/v1"],
    ["IPv4-mapped IPv6 metadata", "https://[::ffff:169.254.169.254]/latest"],
    ["metadata hostname", "https://metadata.google.internal/computeMetadata/v1"],
    ["instance-data hostname", "https://instance-data/latest"],
    ["internal suffix", "https://litellm.cluster.internal/v1"],
    ["local suffix", "https://gateway.local/v1"],
    ["embedded credentials", "https://user:secret@api.example.com/v1"],
    ["query string", "https://api.example.com/v1?target=internal"],
    ["non-http scheme", "ftp://api.example.com/v1"],
  ])("rejects %s", (_label, baseUrl) => {
    expect(reasonFor("openai_compatible", baseUrl, "org")).toBe("LLM_CREDENTIAL_INVALID");
  });

  it("requires a base URL for openai_compatible", () => {
    expect(reasonFor("openai_compatible", null, "org")).toBe("LLM_CREDENTIAL_INVALID");
    expect(reasonFor("openai_compatible", "https://api.example.com/v1", "org")).toBeUndefined();
  });

  it("classifies hosts directly (truth table)", () => {
    expect(orgProviderHostViolation("api.openai.com")).toBeNull();
    expect(orgProviderHostViolation("localhost")).not.toBeNull();
    expect(orgProviderHostViolation("127.0.0.1")).not.toBeNull();
    expect(orgProviderHostViolation("[::1]")).not.toBeNull();
    expect(orgProviderHostViolation("169.254.169.254")).not.toBeNull();
    expect(orgProviderHostViolation("metadata.google.internal")).not.toBeNull();
    expect(orgProviderHostViolation("203.0.113.10")).not.toBeNull(); // TEST-NET-3 is reserved
    expect(orgProviderHostViolation("8.8.8.8")).toBeNull();
    expect(orgProviderHostViolation("2606:4700:4700::1111")).toBeNull();
  });
});

describe("platform-scoped provider base URLs (trusted admin, self-hosted gateways)", () => {
  it("allows http and private hosts for platform-scoped providers", () => {
    expect(
      normalizeProviderBaseUrl("openai_compatible", "http://localhost:4000/v1", "platform"),
    ).toBe("http://localhost:4000/v1");
    expect(
      normalizeProviderBaseUrl("openai_compatible", "http://litellm.internal:4000/v1/", "platform"),
    ).toBe("http://litellm.internal:4000/v1");
    expect(
      normalizeProviderBaseUrl("openai_compatible", "http://10.0.0.5:8080/v1", "platform"),
    ).toBe("http://10.0.0.5:8080/v1");
    expect(normalizeProviderBaseUrl("anthropic", null, "platform")).toBeNull();
  });

  it("still rejects embedded credentials and non-http(s) schemes in every scope", () => {
    expect(reasonFor("openai_compatible", "http://user:pass@localhost:4000/v1", "platform")).toBe(
      "LLM_CREDENTIAL_INVALID",
    );
    expect(reasonFor("openai_compatible", "file:///etc/passwd", "platform")).toBe(
      "LLM_CREDENTIAL_INVALID",
    );
  });
});
