// ---- Authorization: Keto vocabulary and the relation-tuple port ----
//
// This is the kernel half of the auth domain's split (SRV-ID-05): the port and vocabulary other domains
// share. Identity — people, sessions, MFA, login configuration — is not here, because only the auth domain
// consumes it; its port lives in `domains/auth/ports.ts`.

export type AuthSubjectType = "User" | "Agent";

/** Keto subject namespaces for relation tuples. */
export type TupleSubjectType = AuthSubjectType | "Team" | "Collection";

export type AuthNamespace = "Document" | "Team" | "Tag" | "Collection" | "Store" | "Agent";

export type ResourcePermission = "view" | "edit" | "publish";

export interface AuthSubject {
  type: AuthSubjectType;
  id: string;
}

export interface AuthorizationCheckInput {
  subject: AuthSubject;
  permission: ResourcePermission;
  namespace: AuthNamespace;
  objectId: string;
}

export interface TupleSubject {
  type: TupleSubjectType;
  id: string;
  /** Team subject_set relation when binding Collection → Team (e.g. editors, publishers). */
  relation?: string;
}

export interface RelationTuple {
  namespace: AuthNamespace;
  objectId: string;
  relation: string;
  subject: TupleSubject;
}

export interface RelationTupleFilter {
  namespace: AuthNamespace;
  objectId?: string;
  relation?: string;
  /**
   * Direct-subject query (`User:<id>` / `Agent:<id>`). Keto's `subject_id` filter; paired with
   * `subjectSet` is not used. This is how a subject→object reverse read starts without scanning
   * every object in the namespace.
   */
  subjectId?: string;
  subjectSet?: { namespace: TupleSubjectType; object: string; relation: string };
}

export interface AuthorizationPort {
  check(input: AuthorizationCheckInput): Promise<boolean>;
  grant(tuple: RelationTuple): Promise<void>;
  revoke(tuple: RelationTuple): Promise<void>;
  /** Direct User subjects on namespace#editors (excludes subject_set). */
  listDirectUserEditors(namespace: AuthNamespace, objectId: string): Promise<AuthSubject[]>;
  /** Direct User subjects on namespace#publishers (excludes subject_set). */
  listDirectUserPublishers(namespace: AuthNamespace, objectId: string): Promise<AuthSubject[]>;
  listRelationTuples(filter: RelationTupleFilter): Promise<RelationTuple[]>;
}
