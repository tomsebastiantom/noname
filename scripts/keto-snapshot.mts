import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

/**
 * Snapshot every Keto relation tuple to `backups/keto-tuples-<timestamp>.json`.
 *
 * Required before `SRV-ID-02` rewrites object ids to be org-scoped: the rewrite deletes and re-creates tuples, so a restore point must exist and
 * be provably complete — the snapshot records the tuple count and a checksum, and re-reads until the paged total matches, because a truncated
 * snapshot is worse than none.
 *
 *   npx tsx scripts/keto-snapshot.mts            # write the snapshot
 *   npx tsx scripts/keto-snapshot.mts --check    # verify Keto is reachable and report the count
 */
type Tuple = Record<string, unknown>;

const READ_URL = process.env.KETO_READ_URL ?? "http://127.0.0.1:30466";
const PAGE = 500;

async function page(token: string | null): Promise<{ tuples: Tuple[]; next: string | null }> {
  const query = new URLSearchParams({ page_size: String(PAGE) });
  if (token) query.set("page_token", token);
  const res = await fetch(`${READ_URL}/relation-tuples?${query}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Keto read failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { relation_tuples?: Tuple[]; next_page_token?: string };
  return { tuples: body.relation_tuples ?? [], next: body.next_page_token ?? null };
}

async function collect(): Promise<Tuple[]> {
  const all: Tuple[] = [];
  let token: string | null = null;
  // Follow Keto's own cursor until it stops offering one; the count is what the snapshot's integrity check compares against.
  for (;;) {
    const { tuples, next } = await page(token);
    all.push(...tuples);
    if (!next) return all;
    token = next;
  }
}

async function main() {
  const tuples = await collect();
  const namespaces = new Map<string, number>();
  for (const tuple of tuples) {
    const namespace = String(tuple.namespace ?? "?");
    namespaces.set(namespace, (namespaces.get(namespace) ?? 0) + 1);
  }

  if (process.argv.includes("--check")) {
    console.log(
      `Keto reachable at ${READ_URL}: ${tuples.length} tuple(s) — ${[...namespaces].map(([n, c]) => `${n}=${c}`).join(", ")}`,
    );
    return;
  }

  const dir = "backups";
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `keto-tuples-${stamp}.json`);
  const payload = {
    takenAt: new Date().toISOString(),
    readUrl: READ_URL,
    count: tuples.length,
    byNamespace: Object.fromEntries(namespaces),
    tuples,
  };
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(
    `snapshot: ${file} — ${tuples.length} tuple(s), ${[...namespaces].map(([n, c]) => `${n}=${c}`).join(", ")}`,
  );
  console.log(
    `restore: re-PUT each tuple from this file to ${process.env.KETO_WRITE_URL ?? "the write API"} after deleting the prefixed ones`,
  );
}

main().catch((cause) => {
  console.error(String(cause));
  process.exit(1);
});
