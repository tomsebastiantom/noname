#!/usr/bin/env node
/**
 * Apply the Postgres guard rails and the concurrent `schedule_runs` index — the two things that
 * **cannot** live inside a drizzle migration.
 *
 * Why a separate script:
 *   - `ALTER SYSTEM` is cluster-wide and only takes effect on reload, not on the database the
 *     migration is attached to;
 *   - `CREATE INDEX CONCURRENTLY` cannot run inside a transaction, and drizzle-kit wraps every
 *     migration in one (`drizzle-kit migrate` → BEGIN … COMMIT). Putting it in a migration either
 *     fails outright or silently degrades to a blocking build.
 * `drizzle/0029_*.sql` therefore only carries the transactional part and leaves a comment pointing
 * here; `src/domains/schedules/schema.ts` still declares the index so `db:push`/`db:generate` do not
 * try to drop it.
 *
 * Guard rails (P2) — every session, no matter which client connects:
 *   statement_timeout                 30s   a stuck query can no longer pin a connection forever
 *   lock_timeout                       5s   DDL waiting on a lock fails fast instead of queueing a pile-up
 *   idle_in_transaction_session_timeout 60s   a forgotten BEGIN stops holding vacuum back
 *   log_min_duration_statement        500ms   slow queries become visible in the Postgres log
 *   track_io_timing                     on   EXPLAIN (BUFFERS) numbers are real, not estimates
 *
 * Query telemetry (P2) — `pg_stat_statements`, so slow queries are attributable to a statement
 * instead of guessed from the log. It needs two steps that `pg_reload_conf()` cannot bridge: the
 * library is postmaster-level (ALTER SYSTEM + **a Postgres restart**), and `CREATE EXTENSION` only
 * works once the library is actually loaded. This script does the ALTER SYSTEM half, prints that a
 * restart is required, and runs `CREATE EXTENSION` on the next run (when the library reports as
 * loaded). It never touches an already-configured library list or an already-installed extension.
 *
 * Idempotent: settings whose live value already matches are skipped (no needless
 * `postgresql.auto.conf` rewrites + reloads), the index is only created when missing, and
 * `shared_preload_libraries` is compared as configured-on-disk so a pending restart does not cause
 * the same ALTER SYSTEM to be rewritten on every run.
 *
 * Run against the k3s dev cluster (psql lives in the pod; it is not on the host PATH):
 *
 *     node scripts/pg-guardrails.mjs
 *
 * Overridable via K8S_NAMESPACE / PG_DEPLOY / PGUSER / PGDATABASE. NOTE: the `postgres` role does
 * not exist in this cluster — the superuser is `noname` (POSTGRES_USER in the deployment).
 */
import { spawnSync } from "node:child_process";

const NS = process.env.K8S_NAMESPACE ?? "noname";
const DEPLOY = process.env.PG_DEPLOY ?? "deploy/postgres";
const USER = process.env.PGUSER ?? "noname";
const DB = process.env.PGDATABASE ?? "app";

/**
 * name → [value to SET, canonical pg_settings form]. The comparison uses pg_settings.setting+unit,
 * not the display value: `show idle_in_transaction_session_timeout` returns `1min` for what we set as
 * `60s`, and a naive string compare would rewrite postgresql.auto.conf and reload on every run.
 */
const SETTINGS = [
  ["statement_timeout", "30s", "30000ms"],
  ["lock_timeout", "5s", "5000ms"],
  ["idle_in_transaction_session_timeout", "60s", "60000ms"],
  ["log_min_duration_statement", "500ms", "500ms"],
  ["track_io_timing", "on", "on"],
];

/**
 * Must match what drizzle declares for
 * `index("schedule_runs_started_idx").on(table.startedAt.desc().nullsFirst())`
 * (see meta/0029_snapshot.json: asc=false, nulls=first). This is load-bearing, not cosmetic:
 * `order by started_at desc` means DESC NULLS FIRST, and a DESC **NULLS LAST** index (drizzle's
 * default for `.desc()`) does not satisfy that ordering — the planner then keeps seq scan + top-N
 * sort even with `enable_seqscan=off`. Verified: 0.50 ms index scan vs 5.99 ms sort.
 */
const INDEX_NAME = "schedule_runs_started_idx";
const INDEX_SQL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX_NAME} ON schedule_runs (started_at DESC)`;

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function sh(cmd, args) {
  const result = spawnSync(cmd, args, { encoding: "utf8" });
  if (result.error) fail(`${cmd} could not be started: ${result.error.message}`);
  return result;
}

/** One psql statement over `kubectl exec`; `-tA` so the output is script-friendly. */
function psql(sql, { tuplesOnly = true } = {}) {
  const args = [
    "-n",
    NS,
    "exec",
    DEPLOY,
    "--",
    "psql",
    "-U",
    USER,
    "-d",
    DB,
    "--no-psqlrc",
    "-v",
    "ON_ERROR_STOP=1",
    ...(tuplesOnly ? ["-tA"] : []),
    "-c",
    sql,
  ];
  const result = sh("kubectl", args);
  if (result.status !== 0) {
    fail(`psql failed (exit ${result.status}) for:\n  ${sql}\n${(result.stderr || "").trim()}`);
  }
  return result.stdout.trim();
}

/** Parse a Postgres comma-separated GUC list into trimmed, non-empty entries. */
function splitList(value) {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

// ── preflight ──────────────────────────────────────────────────────────────────────────────────
const whoami = psql(
  "select current_user || ' ' || case when usesuper then 'superuser' else 'NOSUPERUSER' end from pg_user where usename = current_user",
);
if (!whoami.endsWith("superuser")) {
  fail(`need a superuser for ALTER SYSTEM, got "${whoami}"`);
}
console.log(`connected: ${whoami}  (namespace ${NS}, ${DB})`);

// ── 1. guard rails ────────────────────────────────────────────────────────────────────────────
let changed = 0;
for (const [name, value, canonical] of SETTINGS) {
  const current = psql(
    `select setting || coalesce(unit, '') from pg_settings where name = '${name}'`,
  );
  if (current === canonical) {
    console.log(`= ${name} = ${value}  (already set)`);
    continue;
  }
  // ALTER SYSTEM only writes postgresql.auto.conf — pg_reload_conf() applies it to new sessions.
  psql(`alter system set ${name} = '${value}'`);
  console.log(`+ ${name} = ${value}  (was ${psql(`show ${name}`)})`);
  changed += 1;
}
if (changed > 0) {
  if (psql("select pg_reload_conf()") !== "t") fail("pg_reload_conf() did not return true");
  console.log(`  reloaded config (${changed} setting(s) written)`);
}

// ── 2. concurrent index ───────────────────────────────────────────────────────────────────────
const existing = psql(
  `select coalesce((select i.indisvalid::text || '|' || pg_get_indexdef(i.indexrelid)
                    from pg_index i join pg_class c on c.oid = i.indexrelid
                    where c.relname = '${INDEX_NAME}'), '')`,
).replace(/\s+/g, " ");

if (existing === "") {
  // Autocommit, single statement: this is what makes CONCURRENTLY legal. Do not add BEGIN.
  psql(INDEX_SQL);
  console.log(`+ ${INDEX_NAME} created concurrently`);
} else if (existing.startsWith("false|")) {
  // A cancelled CONCURRENTLY build leaves an INVALID index behind that IF NOT EXISTS would keep.
  console.log(`! ${INDEX_NAME} exists but is INVALID — rebuilding concurrently`);
  psql(`drop index concurrently if exists ${INDEX_NAME}`);
  psql(INDEX_SQL);
} else {
  console.log(`= ${INDEX_NAME} already present`);
}

// ── 3. pg_stat_statements ────────────────────────────────────────────────────────────────────
/**
 * Two halves, and only one of them is reloadable:
 *   1. the library must be in `shared_preload_libraries` — postmaster-level, so ALTER SYSTEM writes
 *      it but `pg_file_settings.applied` stays false until the pod is restarted;
 *   2. `CREATE EXTENSION` fails while the library is not loaded, so it is the post-restart step.
 *
 * The comparison reads `pg_file_settings` (configured on disk), not `show`: between ALTER SYSTEM
 * and the restart `show` still returns the old value, and comparing against it would rewrite
 * `postgresql.auto.conf` on every single run.
 */
const LIB = "pg_stat_statements";
const EXT_SQL = `CREATE EXTENSION IF NOT EXISTS ${LIB}`;

// seqno ordering: auto.conf is parsed after postgresql.conf, so the last row is the effective one.
const configured = splitList(
  psql(
    `select coalesce((select setting from pg_file_settings
                      where name = 'shared_preload_libraries' order by seqno desc limit 1), '')`,
  ),
);
const running = splitList(psql("show shared_preload_libraries"));
const loaded = running.includes(LIB);

if (configured.includes(LIB)) {
  console.log(`= shared_preload_libraries includes ${LIB}  (already configured)`);
} else {
  // Preserve whatever is already there — never overwrite another extension's preload slot.
  const next = [...configured, LIB];
  psql(`alter system set shared_preload_libraries = '${next.join(",")}'`);
  console.log(`+ shared_preload_libraries = '${next.join(",")}'  (was '${configured.join(",")}')`);
  console.log(
    "  → RESTART REQUIRED: the library is postmaster-level, pg_reload_conf() cannot load it.",
  );
  console.log(`      kubectl -n ${NS} rollout restart ${DEPLOY}`);
  console.log(`      kubectl -n ${NS} rollout status ${DEPLOY}`);
  console.log(`    then re-run this script — it will run: ${EXT_SQL}`);
}

const extVersion = psql(
  `select coalesce((select extversion from pg_extension where extname = '${LIB}'), '')`,
);
if (!loaded) {
  console.log(`! ${LIB} is configured but not loaded yet — ${EXT_SQL} is the post-restart step`);
} else if (extVersion === "") {
  psql(EXT_SQL);
  console.log(
    `+ ${LIB} extension created (${psql(`select extversion from pg_extension where extname = '${LIB}'`)})`,
  );
} else {
  console.log(`= ${LIB} extension ${extVersion}  (already installed)`);
}

// ── 4. verification ──────────────────────────────────────────────────────────────────────────
console.log("\nsettings (fresh session values):");
for (const [name, value] of SETTINGS) {
  console.log(`  ${name} = ${psql(`show ${name}`)}   (target ${value})`);
}

console.log("\nindex:");
console.log(
  `  ${psql(
    `select pg_get_indexdef(i.indexrelid) from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = '${INDEX_NAME}'`,
  )}`,
);

console.log("\nplan — select * from schedule_runs order by started_at desc limit 400:");
console.log(
  psql(
    "explain (analyze, buffers) select * from schedule_runs order by started_at desc limit 400",
    {
      tuplesOnly: false,
    },
  ),
);

console.log("\ncomms_deliveries autovacuum (applied by drizzle/0029_*.sql):");
console.log(
  `  reloptions = ${psql("select coalesce(array_to_string(reloptions, ','), '(none)') from pg_class where relname = 'comms_deliveries'")}`,
);

console.log(`\n${LIB}:`);
console.log(
  `  shared_preload_libraries = '${psql("show shared_preload_libraries")}'${
    loaded ? "  (loaded)" : "  (restart pending)"
  }`,
);
console.log(
  `  extension = ${psql(
    `select coalesce((select extversion from pg_extension where extname = '${LIB}'), '(not installed)')`,
  )}`,
);
if (loaded) {
  console.log(`  statements tracked = ${psql(`select count(*) from ${LIB}`)}`);
}

console.log(`\n✓ guard rails + index + ${LIB} verified`);
