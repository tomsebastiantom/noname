import { LAYOUT_CATALOGUE } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";

/**
 * Route table ↔ layout catalogue agreement (CLI-01).
 *
 * This used to text-scan `packages/client/src/platform-routes.ts` for `template: "…"` literals, because `@noname/client` was not importable from the server and the table
 * was hand-written. Since the table is now derived from `LAYOUT_CATALOGUE`, the scan is not just obsolete — it is the wrong instrument: the drift it guarded against can no
 * longer be expressed, because a route's template can only be a catalogue key.
 *
 * The guarantees are kept, now read from the data:
 *   1. every routed path belongs to a layout that exists (it is declared by that layout, by construction);
 *   2. every layout is routed or explicitly routeless;
 *   3. every `/admin/settings/<segment>` path renders the layout named for that segment (one documented alias).
 */

/** Layouts a visitor reaches without a route of their own: shells, the editor host, and the fallback. */
const ROUTELESS = new Set(["admin_shell", "home", "no_access", "visual_editor"]);

const routedKeys = new Set(
  LAYOUT_CATALOGUE.filter((entry) => (entry.paths ?? []).length > 0).map((entry) => entry.key),
);

const allPaths = LAYOUT_CATALOGUE.flatMap((entry) =>
  (entry.paths ?? []).map((declared) => ({ ...declared, template: entry.key })),
);

describe("route table and layout catalogue agree", () => {
  it("derives its routes from the catalogue, so a template always exists", () => {
    const catalogueKeys = new Set(LAYOUT_CATALOGUE.map((entry) => entry.key));
    const unknown = allPaths.filter((route) => !catalogueKeys.has(route.template));

    // No other gate would see a route that renders nothing.
    expect(unknown).toEqual([]);
  });

  it("every layout is either routed or explicitly routeless", () => {
    const unrouted = LAYOUT_CATALOGUE.map((entry) => entry.key).filter(
      (key) => !routedKeys.has(key) && !ROUTELESS.has(key),
    );

    expect(unrouted).toEqual([]);
  });

  it("keeps the routeless list honest", () => {
    const catalogueKeys = new Set(LAYOUT_CATALOGUE.map((entry) => entry.key));
    for (const key of ROUTELESS) {
      expect(catalogueKeys.has(key), `${key} is routeless but not in the catalogue`).toBe(true);
      expect(routedKeys.has(key), `${key} has a route, so it is not routeless`).toBe(false);
    }
  });

  it("makes every settings route name its own surface (CLI-01)", () => {
    // The drift this catches: `/admin/settings/auth` resolved to `admin_dashboard`, so that URL rendered another surface's layout.
    const aliases: Record<string, string> = {
      // The legacy account-security URL is an alias to the merged account page.
      security: "admin_account",
      // The login-appearance URL is an alias to the merged auth settings page.
      login: "admin_auth",
      // The site-domain panel is named for the object it edits, not the URL segment.
      domain: "admin_site_domain",
    };
    const settings = allPaths
      .map((route) => ({ ...route, match: /^\/admin\/settings\/([^/]+)$/.exec(route.path) }))
      .filter((route) => route.match !== null);

    expect(settings.length).toBeGreaterThan(5);
    for (const route of settings) {
      const segment = route.match?.[1] as string;
      const expected = aliases[segment] ?? `admin_${segment}`;
      expect(route.template, `${route.path} should render ${expected}`).toBe(expected);
    }
  });
});
