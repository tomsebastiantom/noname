import { createSignupRoutes } from "./http/api";
import type { SignupService, SignupServiceDeps } from "./service";
import { createSignupService } from "./service";

export type { SignupErrorCode } from "./errors";
export { SignupError } from "./errors";
export type {
  ProvisioningProgress,
  SignupMailPort,
  SignupOwnerLinkPort,
  SignupOwnerMailPort,
  SignupProvisioningPort,
  SignupRateLimiter,
  SignupRow,
  SignupStore,
  SignupUrls,
} from "./ports";
export type { SignupStatus } from "./schema";
export { normalizeEmail, SIGNUP_FAILURE_CODE, SIGNUP_LIMITS, stepsOf } from "./service";

/**
 * The self-serve signup domain.
 *
 * One factory, so the routes and the service always come from the same deps — the alternative (routes build
 * their own service) is how a route ends up consulting a differently configured rate limiter than the one the
 * tests exercise.
 */
export function createSignupDomain(deps: SignupServiceDeps): {
  service: SignupService;
  routes: ReturnType<typeof createSignupRoutes>;
} {
  const service = createSignupService(deps);
  return { service, routes: createSignupRoutes(service) };
}
