import { resolveSeedIdentity } from "./identity";

/**
 * The demo tenant's directory row is part of the demo fixture.
 *
 * The API slug write goes through site-domain, but that projection deliberately skips an org with no
 * directory row. The seed therefore has to own the fixture row explicitly.
 */
export type DemoDirectoryRow = {
  orgId: string;
  slug: string;
  status: "active";
  provisioningState: "ready";
  isPlatform: "false";
};

export function resolveDemoDirectoryRow(env: NodeJS.ProcessEnv = process.env): DemoDirectoryRow {
  const identity = resolveSeedIdentity(env);
  if (!identity.orgId) {
    throw new Error("ZITADEL_DEMO_ORG_ID is empty — run: pnpm init:zitadel");
  }
  return {
    orgId: identity.orgId,
    slug: identity.storeSlug,
    status: "active",
    provisioningState: "ready",
    isPlatform: "false",
  };
}
