import { readFileSync } from "node:fs";
import { LAYOUT_CATALOGUE } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";

/**
 * A guard, not the fix. `ROUTE_TABLE` in the client is still a hand-written literal and its `template` field is still an
 * untyped string; CLI-01's actual requirement — a `paths`/`nav` field on `LayoutDefault` so the table can be derived, which
 * also needs `@noname/client` to depend on this catalogue — is recorded as CLI-01's remainder.
 *
 * What this catches today is the drift class that is otherwise invisible: a route naming a layout that does not exist, and
 * a layout that quietly loses its route. The catalogue is imported (the server depends on it); the client side is read as
 * text because `@noname/client` does not.
 */
const CLIENT_ROUTES = new URL("../../client/src/platform-routes.ts", import.meta.url);

/** Layouts a visitor reaches without a route of their own: shells, the editor host, and the fallback. */
const ROUTELESS = new Set(["admin_shell", "home", "no_access", "visual_editor"]);

const catalogueKeys = LAYOUT_CATALOGUE.map((entry) => entry.key);
const routeTemplates = [
  ...readFileSync(CLIENT_ROUTES, "utf8").matchAll(/template:\s*"([^"]+)"/g),
].map((match) => match[1] as string);
const routed = new Set(routeTemplates);
const known = new Set(catalogueKeys);

describe("route table and layout catalogue agree", () => {
  it("every route names a layout that exists", () => {
    const unknown = [...routed].filter((template) => !known.has(template));

    // A typo here is a route that renders nothing, and no other gate sees it.
    expect(unknown).toEqual([]);
  });

  it("every layout is either routed or explicitly routeless", () => {
    const unrouted = catalogueKeys.filter((key) => !routed.has(key) && !ROUTELESS.has(key));

    expect(unrouted).toEqual([]);
  });

  it("keeps the routeless list honest", () => {
    for (const key of ROUTELESS) {
      expect(known.has(key), `${key} is routeless but not in the catalogue`).toBe(true);
      expect(routed.has(key), `${key} has a route, so it is not routeless`).toBe(false);
    }
  });
});
