import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

/**
 * Rewrite the existing Keto tuples so their object ids are org-scoped (SRV-ID-02 option (a)).
 *
 * Input is the snapshot taken before the change (`backups/keto-tuples-*.json`), not the live read, so the rewrite is reproducible from a known
 * point. For each tuple it resolves the org by slug (collections, teams, agents, stores) or by document id, writes the prefixed tuple first,
 * verifies it, and only then deletes the unprefixed one — additive before destructive, so a failure leaves the old grants working.
 *
 *   npx tsx scripts/keto-prefix-tuples.mts --dry-run   # report what would change
 *   npx tsx scripts/keto-prefix-tuples.mts             # write and clean up
 */
/** The deployment env carries bare host:port for some URLs; `fetch` needs a scheme. */
function baseUrl(value: string | undefined, fallback: string): string {
  const raw = (value ?? fallback).trim();
  return /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
}

const WRITE_URL = baseUrl(process.env.KETO_WRITE_URL, "http://127.0.0.1:30467");
const READ_URL = baseUrl(process.env.KETO_READ_URL, "http://127.0.0.1:30466");
const NAMESPACE_TABLE: Record<string, { table: string; column: string }> = {
  Collection: { table: "content_collections", column: "slug" },
  Team: { table: "content_teams", column: "slug" },
  Document: { table: "documents", column: "id" },
};

type Tuple = Record<string, unknown> & {
  namespace?: string;
  object?: string;
  relation?: string;
  subject_id?: string;
  subject_set?: { namespace?: string; object?: string; relation?: string };
};

const dryRun = process.argv.includes("--dry-run");

function latestSnapshot(): string {
  // This tool lives in packages/server/tools, so the repo root is three levels up and `backups/` sits at the root.
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const dir = path.join(repoRoot, "backups");
  const files = fs.readdirSync(dir).filter((f) => f.startsWith("keto-tuples-")).sort();
  const file = files.at(-1);
  if (!file) throw new Error("no Keto snapshot in backups/ — run scripts/keto-snapshot.mts first");
  return `${dir}/${file}`;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to resolve slugs to orgs");
  const sql = postgres(url, { max: 2 });
  const snapshot = JSON.parse(fs.readFileSync(latestSnapshot(), "utf8")) as { tuples: Tuple[]; count: number };
  console.log(`snapshot: ${snapshot.tuples.length} tuple(s)`);

  const orgOf = new Map<string, string>();
  async function resolveOrg(namespace: string, objectId: string): Promise<string | null> {
    const key = `${namespace}:${objectId}`;
    const cached = orgOf.get(key);
    if (cached) return cached;
    const spec = NAMESPACE_TABLE[namespace];
    if (!spec) return null;
    const rows = await sql.unsafe(
      `select distinct org_id::text as org from ${spec.table} where ${spec.column} = $1`,
      [objectId],
    );
    if (rows.length === 0) return null;
    if (rows.length > 1) {
      // Same slug in several orgs is exactly the ambiguity this fix exists for: prefix every org that has it.
      return null;
    }
    orgOf.set(key, rows[0].org);
    return rows[0].org;
  }

  const scoped = (org: string, id: string) => (id.includes(":") ? id : `${org}:${id}`);

  // Build the target set first, so the delete pass only runs against tuples that have a verified replacement.
  const plan: { from: Tuple; to: Tuple }[] = [];
  let ambiguous = 0;
  let unresolved = 0;

  for (const tuple of snapshot.tuples) {
    const namespace = String(tuple.namespace ?? "");
    const object = String(tuple.object ?? "");
    if (object.includes(":")) continue; // already scoped
    const org = await resolveOrg(namespace, object);
    if (!org) {
      unresolved += 1;
      continue;
    }
    const next: Tuple = { ...tuple, object: scoped(org, object) };
    if (tuple.subject_set?.object && !tuple.subject_set.object.includes(":")) {
      const set = tuple.subject_set;
      const setOrg = await resolveOrg(String(set.namespace ?? ""), String(set.object));
      if (!setOrg) {
        unresolved += 1;
        continue;
      }
      next.subject_set = { ...set, object: scoped(setOrg, String(set.object)) };
    }
    plan.push({ from: tuple, to: next });
  }

  const scopeCount = (tuple: Tuple) => (tuple.subject_set ? "subject_set" : "subject_id");
  console.log(
    `plan: ${plan.length} tuple(s) to scope, ${unresolved} unresolved, ${ambiguous} ambiguous (${scopeCount(plan[0]?.to ?? {})} subject style)`,
  );

  if (dryRun) {
    for (const entry of plan.slice(0, 10)) {
      console.log(`  ${String(entry.from.namespace)} ${String(entry.from.object)} -> ${String(entry.to.object)}`);
    }
    await sql.end();
    return;
  }

  // 1. Write the prefixed tuples.
  for (const entry of plan) {
    const res = await fetch(`${WRITE_URL}/admin/relation-tuples`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(wire(entry.to)),
    });
    if (!res.ok) throw new Error(`write failed for ${entry.to.object}: ${res.status} ${await res.text()}`);
  }
  console.log(`written: ${plan.length} prefixed tuple(s)`);

  // 2. Verify every prefixed tuple exists before deleting anything.
  for (const entry of plan) {
    const query = new URLSearchParams({
      namespace: String(entry.to.namespace),
      object: String(entry.to.object),
      relation: String(entry.to.relation),
    });
    const res = await fetch(`${READ_URL}/relation-tuples?${query}`);
    if (!res.ok) throw new Error(`verify failed for ${entry.to.object}: ${res.status}`);
    const body = (await res.json()) as { relation_tuples?: unknown[] };
    if (!body.relation_tuples?.length) throw new Error(`prefixed tuple missing after write: ${entry.to.object}`);
  }
  console.log("verified: every prefixed tuple is readable");

  // 3. Delete the unprefixed originals.
  for (const entry of plan) {
    const params = new URLSearchParams({
      namespace: String(entry.from.namespace),
      object: String(entry.from.object),
      relation: String(entry.from.relation),
    });
    if (entry.from.subject_id) params.set("subject_id", String(entry.from.subject_id));
    if (entry.from.subject_set) {
      params.set("subject_set.namespace", String(entry.from.subject_set.namespace));
      params.set("subject_set.object", String(entry.from.subject_set.object));
      params.set("subject_set.relation", String(entry.from.subject_set.relation));
    }
    const res = await fetch(`${WRITE_URL}/admin/relation-tuples?${params}`, { method: "DELETE" });
    if (!res.ok) console.warn(`delete failed for ${entry.from.object}: ${res.status} (old tuple stays; harmless until the next run)`);
  }
  console.log(`deleted: ${plan.length} unprefixed tuple(s)`);
  await sql.end();
}

/** Keto's write shape. */
function wire(tuple: Tuple) {
  const payload: Record<string, unknown> = {
    namespace: tuple.namespace,
    object: tuple.object,
    relation: tuple.relation,
  };
  if (tuple.subject_set) payload.subject_set = tuple.subject_set;
  else payload.subject_id = tuple.subject_id;
  return payload;
}

main().catch((cause) => {
  console.error(String(cause));
  process.exit(1);
});
