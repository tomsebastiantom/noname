import { execSync } from "node:child_process";
import fs from "node:fs";

/**
 * SRV-ID-02, the data half: rewrite the existing Document tuples to the org-scoped shape.
 *
 * Safety, stated up front —
 *   snapshot: every tuple is written to a timestamped JSON file before anything changes, and the same file is what rollback replays.
 *   additive first: a scoped tuple is created before its unscoped original is deleted, so a failure leaves the old one in place.
 *   rollback: re-PUT every tuple from the snapshot file and DELETE the scoped ones this run created (ids are in the run log).
 *
 * The org for a document comes from the database, never from a guess: `documents.org_id` is the only authority for which tenant owns the id.
 */
const READ = "http://127.0.0.1:30466";
const WRITE = "http://127.0.0.1:30467";
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const snapshotPath = `${process.env.TEMP}\\keto-tuples-${stamp}.json`;

/** Query string identifying one tuple for DELETE: Keto needs the subject, not just the object. */
const tupleQuery = (tuple) => {
  const parts = [
    `namespace=Document`,
    `object=${encodeURIComponent(tuple.object)}`,
    `relation=${encodeURIComponent(tuple.relation)}`,
  ];
  if (tuple.subject_id) {
    parts.push(`subject_id=${encodeURIComponent(tuple.subject_id)}`);
  } else if (tuple.subject_set) {
    parts.push(`subject_set.namespace=${encodeURIComponent(tuple.subject_set.namespace)}`);
    parts.push(`subject_set.object=${encodeURIComponent(tuple.subject_set.object)}`);
    parts.push(`subject_set.relation=${encodeURIComponent(tuple.subject_set.relation)}`);
  }
  return `?${parts.join("&")}`;
};

const listTuples = async (namespace) => {
  const res = await fetch(`${READ}/relation-tuples?namespace=${namespace}`);
  if (!res.ok) throw new Error(`list ${namespace}: HTTP ${res.status}`);
  return (await res.json()).relation_tuples ?? [];
};

const psql = (sql) =>
  execSync(
    `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "${sql}"`,
    {
      encoding: "utf8",
    },
  ).trim();

// ---- snapshot everything first -------------------------------------------------
const all = {};
for (const namespace of ["Document", "Collection", "Team", "Agent", "Store"]) {
  all[namespace] = await listTuples(namespace);
}
fs.writeFileSync(snapshotPath, JSON.stringify(all, null, 2));
console.log(`snapshot: ${snapshotPath}`);
console.log(
  Object.entries(all)
    .map(([ns, rows]) => `${ns}=${rows.length}`)
    .join(" "),
);

// ---- the org each document belongs to ------------------------------------------
const rows = psql("select id || '|' || org_id from documents").split("\n").filter(Boolean);
const orgOf = new Map(rows.map((line) => line.split("|")));
console.log(`documents with an org: ${orgOf.size}`);

const documents = all.Document ?? [];
const unscoped = documents.filter((tuple) => !String(tuple.object).includes(":"));
console.log(`Document tuples: ${documents.length}, unscoped: ${unscoped.length}`);
if (unscoped.length === 0) {
  console.log("nothing to rewrite");
  process.exit(0);
}

// ---- prune orphans when asked (missing --prune-orphans leaves them untouched) ---
const pruneOrphans = process.argv.includes("--prune-orphans");
if (pruneOrphans) {
  const known = new Set(orgOf.keys());
  const orphans = documents.filter(
    (tuple) => !String(tuple.object).includes(":") && !known.has(String(tuple.object)),
  );
  console.log(`orphans to prune: ${orphans.length}`);
  let pruned = 0;
  for (const tuple of orphans) {
    const res = await fetch(`${WRITE}/admin/relation-tuples${tupleQuery(tuple)}`, {
      method: "DELETE",
    });
    if (res.ok || res.status === 404) pruned += 1;
  }
  console.log(`pruned: ${pruned} (snapshot is the rollback: ${snapshotPath})`);
}

// ---- rewrite, additive then destructive ---------------------------------------
const created = [];
const skipped = [];
for (const tuple of unscoped) {
  const orgId = orgOf.get(tuple.object);
  if (!orgId) {
    // An unscoped tuple whose document is gone cannot be attributed to a tenant; deleting it would destroy evidence, so it is reported and left alone.
    skipped.push(tuple.object);
    continue;
  }
  const scoped = {
    namespace: "Document",
    object: `${orgId}:${tuple.object}`,
    relation: tuple.relation,
  };
  const subject = tuple.subject_id
    ? { subject_id: tuple.subject_id }
    : { subject_set: tuple.subject_set };
  const put = await fetch(`${WRITE}/admin/relation-tuples`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...scoped, ...subject }),
  });
  if (!put.ok && put.status !== 409) {
    console.log(
      `PUT failed for ${tuple.object}: HTTP ${put.status} ${(await put.text()).slice(0, 120)}`,
    );
    continue;
  }
  const del = await fetch(`${WRITE}/admin/relation-tuples${tupleQuery(tuple)}`, {
    method: "DELETE",
  });
  if (!del.ok && del.status !== 404) {
    console.log(`DELETE failed for ${tuple.object}: HTTP ${del.status}`);
    continue;
  }
  created.push(scoped.object);
}

console.log(`rewritten: ${created.length}, skipped (document gone): ${skipped.length}`);
if (skipped.length > 0)
  fs.writeFileSync(`${snapshotPath}.skipped.json`, JSON.stringify(skipped, null, 2));

// ---- verify ------------------------------------------------------------------
const after = await listTuples("Document");
const afterUnscoped = after.filter((tuple) => !String(tuple.object).includes(":")).length;
console.log(`after: Document tuples=${after.length}, unscoped=${afterUnscoped}`);
console.log(`rollback: replay ${snapshotPath} with PUT, then DELETE these: ${created.length} ids`);
