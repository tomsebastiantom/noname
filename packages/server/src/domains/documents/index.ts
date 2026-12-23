export { createContentTeamScope } from "./adapters/content-scope";
export { redactAuthProviderSecrets } from "./content-types/auth-provider/content";
export * from "./contracts";
export { createDocumentsDomain, type DocumentsDomainDeps } from "./domain";
export { createRedirectEdgeRoutes } from "./http/routes/redirects-edge";
export { createStorefrontContentRoutes } from "./http/routes/storefront-content";
/**
 * The content write pipeline's validator, exported for the one caller outside this domain that must validate a
 * proposal **without** writing it: the agent draft-producing tools (F4 D4 — "validate with the applier's own
 * validator before proposing"). A second implementation would be a second answer to "would this apply?", which is
 * exactly the gap G4 the decision closes.
 */
export { buildContentData, prepareContentWrite } from "./services/content-write";
export { validateSpec, validateTemplateName } from "./services/layout-helpers";
export { isReservedRoutePath } from "./services/reserved-paths";
export { canonicalRouteLocale, canonicalRoutePath } from "./services/routes.service";
export { contentValidator } from "./validation/validator";
