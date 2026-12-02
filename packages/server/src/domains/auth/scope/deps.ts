import type { StaffRole } from "@noname/auth";
import type { Database } from "../../../drizzle";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentStorage } from "../../../kernel/documents/ports";
import type { ContentTeamScopePort } from "../../../kernel/documents/ports/content-scope";

export interface ScopeDeps {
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
