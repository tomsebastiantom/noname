import {
  type CommerceStaticContribution,
  createCommerceContribution,
  createCommerceStaticContribution,
  type VerticalManifest,
} from "@noname/verticals/commerce";
import { registerVerticalPermissions } from "./vertical-permissions";

/**
 * The commerce vertical's composition, out of `bootstrap.ts` (which must keep shrinking).
 *
 * Two steps, because the order is forced: the aggregate domain needs the guards, and the capabilities need the aggregate domain. The static half has neither dependency, so bootstrap
 * creates it first and hands the finished engine to {@link composeCommerceContribution}.
 */
export function createCommerceStaticManifest() {
  // Boot registration rides on the first composition step the composition root calls (VER-03 item 7):
  // every vertical manifest is validated, and the projection's vertical references are checked, before
  // any route is mounted. A second vertical registers here too — no kernel edit for its vocabulary.
  registerVerticalPermissions();
  return createCommerceStaticContribution();
}

export function composeCommerceContribution(
  staticManifest: CommerceStaticContribution,
  deps: Parameters<typeof createCommerceContribution>[0],
): VerticalManifest {
  return { ...staticManifest, ...createCommerceContribution(deps) };
}
