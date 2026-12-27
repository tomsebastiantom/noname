export type SiteAddressLocation = {
  protocol?: string;
  hostname?: string;
  port?: string;
};

/**
 * Derive the public URL for a site slug from the admin host that is serving the form.
 *
 * The tenant admin runs on the tenant host and the platform console on the `platform` host, so the
 * tenant base domain is the host suffix after the first label; the slug replaces that first label.
 * Returning `null` is deliberate: an IP or single-label host has no tenant base to substitute, and
 * inventing one would render a pseudo-URL. Callers show the bare slug under an explicit site-address
 * label in that case. No server contract is involved.
 */
export function siteAddressUrl(
  slug: string,
  location: SiteAddressLocation | undefined,
): string | null {
  const address = slug.trim();
  if (!address) return null;
  const hostname = location?.hostname?.trim() ?? "";
  if (!hostname) return null;
  const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.includes(":");
  const labels = hostname.split(".");
  const base =
    hostname === "localhost"
      ? "localhost"
      : isIp || labels.length < 2
        ? null
        : labels.slice(1).join(".");
  if (!base) return null;
  const port = location?.port ? `:${location.port}` : "";
  return `${location?.protocol ?? "https:"}//${address}.${base}${port}`;
}
