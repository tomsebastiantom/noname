import { createZitadelUserDirectory } from "../../../kernel/auth/zitadel/user-directory";
import type { ReplayUserDirectory } from "../replay-identity";

/**
 * The ZITADEL directory the replay list reads through.
 *
 * The kernel owns the user reads; this adapter is just the analytics-facing name for the same directory the agent
 * registry uses, so there is one implementation of each read.
 */
export function createZitadelReplayUserDirectory(): ReplayUserDirectory {
  return createZitadelUserDirectory();
}
