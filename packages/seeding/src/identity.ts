/**
 * The demo's identity, resolved once (SEED-06).
 *
 * `API_BASE` was declared in four modules, the demo slug in four more, and the org id in two — changing the demo store
 * meant editing files with no compiler help, and the `SeedContext` that exists to carry exactly these values was never
 * read.
 */
export type SeedIdentity = {
  apiBase: string;
  storeSlug: string;
  orgId: string;
};

const DEFAULT_API_BASE = "http://127.0.0.1:3100";
const DEFAULT_STORE_SLUG = "yogastore";

export function resolveSeedIdentity(env: NodeJS.ProcessEnv = process.env): SeedIdentity {
  return {
    apiBase: env.API_BASE?.trim() || DEFAULT_API_BASE,
    storeSlug: env.DEMO_STORE_SLUG?.trim() || DEFAULT_STORE_SLUG,
    orgId: env.ZITADEL_DEMO_ORG_ID?.trim() ?? "",
  };
}

/**
 * The module-scope API base.
 *
 * The profile modules call `api()` from dozens of places; threading a base through every one would be a larger change
 * than the finding asks for, so the base is resolved here once and imported where it is needed — one declaration and one
 * default, instead of four of each.
 */
export const SEED_API_BASE = resolveSeedIdentity().apiBase;
