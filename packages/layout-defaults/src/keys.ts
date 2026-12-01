/**
 * Layout keys that more than one module has to agree on.
 *
 * `home` is tenant-owned but written by three seeding profiles — starter, platform demo, commerce — and each one replaces the previous
 * document. That is correct (a re-seed owns the key), but it means the *spelling* must not drift: a typo saves a second page under a
 * different key while the storefront keeps serving the old one, which is a divergence no type checks.
 *
 * Precedence, recorded because it is intentional: **starter < platform demo < commerce; the last profile seeded owns `home`**.
 *
 * Not to be confused with the admin nav item `{ id: "home", href: "/admin" }`, which is a navigation id and stays a literal.
 */
export const HOME_LAYOUT_KEY = "home";

/**
 * The commerce profile's own layout keys. They are tenant-owned pages rather than catalogue entries, but the same argument applies: they are
 * written by a seeding profile and read by the storefront, so the spelling lives here instead of at each call site.
 */
export const PRODUCT_DETAIL_LAYOUT_KEY = "product_detail";
export const COLLECTION_LAYOUT_KEY = "collection";
export const SEARCH_LAYOUT_KEY = "search";
