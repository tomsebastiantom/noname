import {
  type CommerceStaticContribution,
  createCommerceContribution,
  createCommerceStaticContribution,
  type VerticalManifest,
} from "@noname/verticals/commerce";

/**
 * The commerce vertical's composition, out of `bootstrap.ts` (which must keep shrinking).
 *
 * Two steps, because the order is forced: the machine domain needs the guards, and the capabilities need the machine domain. The static half has neither dependency, so bootstrap
 * creates it first and hands the finished engine to {@link composeCommerceContribution}.
 */
export function createCommerceStaticManifest() {
  return createCommerceStaticContribution();
}

export function composeCommerceContribution(
  staticManifest: CommerceStaticContribution,
  deps: Parameters<typeof createCommerceContribution>[0],
): VerticalManifest {
  return { ...staticManifest, ...createCommerceContribution(deps) };
}
