import type { AuthorizationPort } from "../../../kernel/auth/ports";
import { ketoReadUrl, ketoWriteUrl } from "../authorization-config";
import { createKetoAuthorizationAdapter } from "./keto/authorization";

function ketoAdapter(): AuthorizationPort {
  return createKetoAuthorizationAdapter({
    readUrl: ketoReadUrl(),
    writeUrl: ketoWriteUrl(),
  });
}

/** Document scope checks and tuple writes — always Keto (requires Keto running). */
export function createAuthorization(): AuthorizationPort {
  return ketoAdapter();
}
