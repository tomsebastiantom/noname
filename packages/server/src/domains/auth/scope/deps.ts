import type { StaffRole } from "@noname/auth";
import type { Database } from "../../../drizzle";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentStorage } from "../../../kernel/documents/ports";
import type { ContentTeamScopePort } from "../../../kernel/documents/ports/content-scope";

export interface ScopeDeps {
  /**
   * @deprecated Unread since SRV-ID-05: teams and collections go through `ContentTeamScopePort`. Kept only because removing it needs a `bootstrap.ts` line, and
   * that file is at its ceiling. Delete with the next verified bootstrap edit.
   */
  db: Database;
  storage: DocumentStorage;
  tupleWriter: Pick<AuthorizationPort, "grant" | "revoke">;
  tupleReader: Pick<
    AuthorizationPort,
    "listDirectUserEditors" | "listDirectUserPublishers" | "listRelationTuples"
  >;
  resolveUserStaffRole: (orgId: string, userId: string) => Promise<StaffRole | null>;
  /** Teams, through the documents domain's adapter rather than its table (SRV-C-04). */
  teams: ContentTeamScopePort;
}
