import type { StaffRole } from "@noname/auth";
import type { Database } from "../../../drizzle";
import type { ContentTeamScopePort } from "../../documents/adapters/content-scope";
import type { DocumentStorage } from "../../documents/ports";
import type { AuthorizationPort } from "../ports";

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
