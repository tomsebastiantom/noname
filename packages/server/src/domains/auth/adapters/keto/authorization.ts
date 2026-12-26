import type {
  AuthNamespace,
  AuthorizationCheckInput,
  AuthorizationPort,
  RelationTuple,
  RelationTupleFilter,
  TupleSubjectType,
} from "../../../../kernel/auth/ports";
import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";

/**
 * Namespaces whose object ids must carry the org (SRV-ID-02). `Document` included on purpose: a UUID is globally unique, but one id shape for every namespace
 * is what keeps the write path, the read path and the rewrite script in agreement — the second shape is how a tuple ends up invisible to a scoped read.
 */
const ORG_SCOPED_NAMESPACES = new Set(["Collection", "Team", "Agent", "Store", "Document"]);

/** Reject an unscoped slug-keyed object id before it reaches Keto (SRV-ID-02). */
function requireScopedObjectId(namespace: string, objectId: string): void {
  if (!ORG_SCOPED_NAMESPACES.has(namespace)) return;
  if (!objectId.includes(":")) {
    throw new ValidationError(
      "objectId",
      `${namespace} object ids must be org-scoped (org:slug), got "${objectId}"`,
    );
  }
}

function parseListedTuple(raw: Record<string, unknown>): RelationTuple | null {
  const namespace = raw.namespace;
  const objectId = raw.object;
  const relation = raw.relation;
  if (
    typeof namespace !== "string" ||
    typeof objectId !== "string" ||
    typeof relation !== "string"
  ) {
    return null;
  }

  const subjectSet = raw.subject_set;
  if (subjectSet && typeof subjectSet === "object" && !Array.isArray(subjectSet)) {
    const set = subjectSet as Record<string, unknown>;
    const setNs = set.namespace;
    const setObject = set.object;
    const setRelation = set.relation;
    if (typeof setNs === "string" && typeof setObject === "string") {
      return {
        namespace: namespace as AuthNamespace,
        objectId,
        relation,
        subject: {
          type: setNs as TupleSubjectType,
          id: setObject,
          relation: typeof setRelation === "string" ? setRelation : undefined,
        },
      };
    }
  }

  const subjectId = raw.subject_id;
  if (typeof subjectId === "string") {
    const colon = subjectId.indexOf(":");
    if (colon <= 0) return null;
    const type = subjectId.slice(0, colon);
    const id = subjectId.slice(colon + 1);
    if ((type === "User" || type === "Agent") && id) {
      return {
        namespace: namespace as AuthNamespace,
        objectId,
        relation,
        subject: { type, id },
      };
    }
  }

  return null;
}

function listQuery(filter: RelationTupleFilter): URLSearchParams {
  const params = new URLSearchParams({ namespace: filter.namespace });
  if (filter.objectId) params.set("object", filter.objectId);
  if (filter.relation) params.set("relation", filter.relation);
  if (filter.subjectId) params.set("subject_id", filter.subjectId);
  if (filter.subjectSet) {
    params.set("subject_set.namespace", filter.subjectSet.namespace);
    params.set("subject_set.object", filter.subjectSet.object);
    params.set("subject_set.relation", filter.subjectSet.relation);
  }
  return params;
}

function subjectId(subject: { type: string; id: string }): string {
  return `${subject.type}:${subject.id}`;
}

/** Collection → Team bindings and Collection → Collection parents use subject_set. */
function tuplePayload(tuple: RelationTuple): Record<string, unknown> {
  const base = {
    namespace: tuple.namespace,
    object: tuple.objectId,
    relation: tuple.relation,
  };
  if (tuple.subject.type === "Team" || tuple.subject.type === "Collection") {
    return {
      ...base,
      subject_set: {
        namespace: tuple.subject.type,
        object: tuple.subject.id,
        relation: tuple.subject.relation ?? "",
      },
    };
  }
  return {
    ...base,
    subject_id: subjectId(tuple.subject),
  };
}

function revokeQuery(tuple: RelationTuple): URLSearchParams {
  const payload = tuplePayload(tuple);
  const params = new URLSearchParams({
    namespace: String(payload.namespace),
    object: String(payload.object),
    relation: String(payload.relation),
  });
  if (payload.subject_set) {
    const set = payload.subject_set as { namespace: string; object: string; relation: string };
    params.set("subject_set.namespace", set.namespace);
    params.set("subject_set.object", set.object);
    params.set("subject_set.relation", set.relation);
  } else if ("subject_id" in payload) {
    params.set("subject_id", String(payload.subject_id));
  }
  return params;
}

async function listDirectUsers(
  fetchFn: typeof fetch,
  readUrl: string,
  namespace: string,
  objectId: string,
  relation: string,
): Promise<{ type: "User"; id: string }[]> {
  const out: { type: "User"; id: string }[] = [];
  let pageToken: string | undefined;
  const seenTokens = new Set<string>();
  for (;;) {
    const params = new URLSearchParams({
      namespace,
      object: objectId,
      relation,
      page_size: "100",
    });
    if (pageToken) params.set("page_token", pageToken);
    const res = await fetchFn(`${readUrl}/relation-tuples?${params}`);
    if (!res.ok) {
      throw new ServiceUnavailableError(`Keto list failed: ${res.status} ${await res.text()}`);
    }
    const body = (await res.json()) as {
      relation_tuples?: { subject_id?: string; subject_set?: unknown }[];
      next_page_token?: string;
    };
    for (const tuple of body.relation_tuples ?? []) {
      if (tuple.subject_set) continue;
      const sid = tuple.subject_id;
      if (!sid?.startsWith("User:")) continue;
      const id = sid.slice("User:".length);
      if (id) out.push({ type: "User", id });
    }
    const token = body.next_page_token?.trim();
    if (!token) break;
    if (token === pageToken || seenTokens.has(token)) {
      throw new ServiceUnavailableError("Keto user listing did not advance past its page token");
    }
    if (pageToken) seenTokens.add(pageToken);
    pageToken = token;
  }
  return out;
}

export function createKetoAuthorizationAdapter(deps: {
  readUrl: string;
  writeUrl: string;
  fetchImpl?: typeof fetch;
}): AuthorizationPort {
  const fetchFn = deps.fetchImpl ?? fetch;

  return {
    async check(input: AuthorizationCheckInput): Promise<boolean> {
      requireScopedObjectId(input.namespace, input.objectId);
      const res = await fetchFn(`${deps.readUrl}/relation-tuples/check/openapi`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          namespace: input.namespace,
          object: input.objectId,
          relation: input.permission,
          subject_id: subjectId(input.subject),
        }),
      });
      if (!res.ok) {
        throw new ServiceUnavailableError(`Keto check failed: ${res.status} ${await res.text()}`);
      }
      const body = (await res.json()) as { allowed?: boolean };
      return body.allowed === true;
    },

    async grant(tuple: RelationTuple): Promise<void> {
      requireScopedObjectId(tuple.namespace, tuple.objectId);
      if (tuple.subject.type === "Team" || tuple.subject.type === "Collection") {
        requireScopedObjectId(tuple.subject.type, tuple.subject.id);
      }
      const res = await fetchFn(`${deps.writeUrl}/admin/relation-tuples`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(tuplePayload(tuple)),
      });
      if (!res.ok) {
        throw new ServiceUnavailableError(`Keto grant failed: ${res.status} ${await res.text()}`);
      }
    },

    async revoke(tuple: RelationTuple): Promise<void> {
      const params = revokeQuery(tuple);
      const res = await fetchFn(`${deps.writeUrl}/admin/relation-tuples?${params}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        throw new ServiceUnavailableError(`Keto revoke failed: ${res.status} ${await res.text()}`);
      }
    },

    async listDirectUserEditors(namespace, objectId): Promise<{ type: "User"; id: string }[]> {
      return listDirectUsers(fetchFn, deps.readUrl, namespace, objectId, "editors");
    },

    async listDirectUserPublishers(namespace, objectId): Promise<{ type: "User"; id: string }[]> {
      return listDirectUsers(fetchFn, deps.readUrl, namespace, objectId, "publishers");
    },

    async listRelationTuples(filter: RelationTupleFilter): Promise<RelationTuple[]> {
      const out: RelationTuple[] = [];
      let pageToken: string | undefined;
      const seenTokens = new Set<string>();
      for (;;) {
        const params = listQuery(filter);
        params.set("page_size", "100");
        if (pageToken) params.set("page_token", pageToken);
        const res = await fetchFn(`${deps.readUrl}/relation-tuples?${params}`);
        if (!res.ok) {
          throw new ServiceUnavailableError(`Keto list failed: ${res.status} ${await res.text()}`);
        }
        const body = (await res.json()) as {
          relation_tuples?: Record<string, unknown>[];
          next_page_token?: string;
        };
        for (const raw of body.relation_tuples ?? []) {
          const tuple = parseListedTuple(raw);
          if (tuple) out.push(tuple);
        }
        const token = body.next_page_token?.trim();
        if (!token) break;
        if (token === pageToken || seenTokens.has(token)) {
          throw new ServiceUnavailableError(
            "Keto tuple listing did not advance past its page token",
          );
        }
        if (pageToken) seenTokens.add(pageToken);
        pageToken = token;
      }
      return out;
    },
  };
}
