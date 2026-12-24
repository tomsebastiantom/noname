/**
 * The demo tenant's explicit site default.
 *
 * `seed:demo` owns the fixture's site locale configuration just as it owns the directory row: a fresh
 * reset + seed must leave `yogastore` ready **and** configured with an explicit default, because
 * public serving refuses a tenant with no explicit default (no implicit `en-US` is synthesized).
 *
 * The write uses the tenant locale endpoint's initial-set semantics: an unconfigured tenant gets
 * `{ locales: ["en-US"], defaultLocale: "en-US", missingLocalePolicy: "not_found" }`; a tenant that
 * already has an explicit default is left untouched (an operator may have changed it, and later
 * default changes belong to the guided migration, not to a re-seed).
 */
export const DEMO_SITE_DEFAULT_LOCALE = "en-US";

export type DemoLocaleInitialSet = {
  locales: string[];
  defaultLocale: string;
  missingLocalePolicy: "not_found";
};

/** A fresh copy of the demo fixture's initial locale configuration (the API endpoint's initial-set body). */
export function demoLocaleInitialSet(): DemoLocaleInitialSet {
  return {
    locales: [DEMO_SITE_DEFAULT_LOCALE],
    defaultLocale: DEMO_SITE_DEFAULT_LOCALE,
    missingLocalePolicy: "not_found",
  };
}
