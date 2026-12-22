import type { CursorCodec } from "../../kernel/http/pagination";
import { authCursorCodec } from "./pagination";
import type { AuthorizationService } from "./ports";
import { createBindingOps } from "./scope/bindings";
import { createCollectionOps } from "./scope/collections";
import type { ScopeDeps } from "./scope/deps";
import { createDocumentAccessOps } from "./scope/document-access";
import { createSessionAuthorityOps } from "./scope/session-authority";
import { createTeamOps } from "./scope/teams";
import { createUserAccessOps } from "./scope/user-access";

/**
 * The authorization service: the scope catalog, the Keto relation tuples that grant on it, and the permission
 * projection a session carries.
 *
 * Its counterpart is `identity-service.ts`. The two are composed in `composition.ts` and handed to the routes
 * that need each one — this module imports nothing from identity, and identity imports nothing from here
 * (SRV-ID-05). A method that would need both is a seam that has not been drawn, not a reason to import one
 * service into the other.
 */
export function createAuthorizationService(
  deps: ScopeDeps,
  options: { cursorCodec?: CursorCodec } = {},
): AuthorizationService {
  const cursorCodec = options.cursorCodec ?? authCursorCodec();
  return {
    ...createCollectionOps(deps, cursorCodec),
    ...createTeamOps(deps, cursorCodec),
    ...createBindingOps(deps, cursorCodec),
    ...createDocumentAccessOps(deps, cursorCodec),
    ...createUserAccessOps(deps, cursorCodec),
    ...createSessionAuthorityOps(),
  };
}
