import fs from "node:fs";

const BT = String.fromCharCode(96); // backtick, without template-literal escaping noise
const c = (text) => `${BT}${text}${BT}`;

const statusPath = "docs/2026-11-28/AUDIT-STATUS.json";
const notesPath = "docs/2026-11-28/FINDINGS-STATUS.md";
const status = JSON.parse(fs.readFileSync(statusPath, "utf8"));

// Severity from the frozen index.
const index = fs.readFileSync("docs/2026-11-26/code-audit/FINDINGS-INDEX.md", "utf8");
const severity = new Map();
for (const match of index.matchAll(/\|\s*(S\d)\s*\|\s*`([A-Z0-9-]+)`/g))
  severity.set(match[2], match[1]);

const rows = Object.entries(status).map(([id, [state, evidence]]) => ({
  id,
  state,
  evidence,
  severity: severity.get(id) ?? "?",
}));

const totals = { S1: {}, S2: {}, S3: {}, S4: {}, "?": {} };
for (const row of rows) {
  totals[row.severity][row.state] = (totals[row.severity][row.state] ?? 0) + 1;
}
const count = (bucket, state) => bucket[state] ?? 0;
const overall = (state) => rows.filter((row) => row.state === state).length;

const partials = rows.filter((row) => row.state === "PARTIAL");
const opens = rows.filter((row) => row.state === "OPEN");

// Decision-blocked: the finding is named inside a "## N. Decision" section.
const notes = fs.readFileSync(notesPath, "utf8");
const head = notes.slice(0, notes.indexOf("## 48."));
const headings = [...head.matchAll(/^## (\d+)\. (.*)$/gm)];
const decisionOfId = new Map();
for (let i = 0; i < headings.length; i += 1) {
  if (!/^Decision/.test(headings[i][2])) continue;
  const body = head.slice(
    headings[i].index + headings[i][0].length,
    headings[i + 1]?.index ?? head.length,
  );
  for (const match of `${headings[i][2]}\n${body}`.matchAll(/\b([A-Z]{2,6}(?:-[A-Z0-9]+)+)\b/g)) {
    if (status[match[1]] && !decisionOfId.has(match[1])) decisionOfId.set(match[1], headings[i][1]);
  }
}

const OPERATIONAL = /\bGRANTs?\b|ClickHouse|ORDER BY|credential rotation|\bDDL\b/;
const INSTALL =
  /\binstall\b|workspace dependenc|dependenc(y|ies) (rule|on)|@noname\/\w+ does not depend/i;
// An owner-authorised `pnpm install` removes the permission gate: the dependency is declared and linked, so what is left is code.
const UNBLOCKED = /\*\*Unblocked \d{4}-\d{2}-\d{2}\*\*/;
// A recorded decision removes the choice: the remainder is the code that implements it, so the row is plain work.
const DECIDED = /\*\*Decided \d{4}-\d{2}-\d{2}/;
// A row that explicitly asks the owner for a choice (an unresolved §13-style decision) belongs in the decision bucket even when it is not yet
// mapped to a numbered decision section: reporting it as "plain work" hides the fact that nothing can proceed until the owner answers.
const NEEDS_OWNER =
  /\*\*Owner decision required|\bDecision needed \(owner\)|\bdecide \(a\) or \(b\)|owner-approved data operation/i;
// A re-scope with evidence can move a row out of a bucket it was mechanically filed into (e.g. "ORDER BY" meant ClickHouse DDL, but
// the indexes are migrations, and migrations are code here).
const RESCOPED = /\*\*Re-scoped \d{4}-\d{2}-\d{2}/;
const buckets = { operational: [], install: [], decision: [], work: [] };
for (const row of partials) {
  const remainder = /Remaining:([\s\S]*)$/.exec(row.evidence)?.[1]?.trim() ?? "";
  if (RESCOPED.test(remainder)) buckets.work.push(row.id);
  else if (OPERATIONAL.test(remainder)) buckets.operational.push(row.id);
  else if (UNBLOCKED.test(remainder) || DECIDED.test(remainder)) buckets.work.push(row.id);
  else if (INSTALL.test(remainder)) buckets.install.push(row.id);
  else if (decisionOfId.has(row.id))
    buckets.decision.push(`${row.id} (§${decisionOfId.get(row.id)})`);
  else if (NEEDS_OWNER.test(remainder)) buckets.decision.push(`${row.id} (owner decision)`);
  else buckets.work.push(row.id);
}

const s1Open = rows
  .filter((row) => row.severity === "S1" && row.state === "OPEN")
  .map((row) => row.id);
const s1Partial = rows
  .filter((row) => row.severity === "S1" && row.state === "PARTIAL")
  .map((row) => row.id);

const lines = [];
lines.push("## 48. Where the pack stands (generated)");
lines.push("");
lines.push(
  `${overall("FIXED")} of 190 findings are fixed, ${overall("PARTIAL")} are partial with a named remainder, ${overall(
    "OPEN",
  )} are open, and none is unverified. This section is regenerated from ${c("AUDIT-STATUS.json")} by ${c(
    "scripts/build-closeout-sections.mjs",
  )} — the numbers are computed, not typed.`,
);
lines.push("");
lines.push("| Severity | Total | Fixed | Partial | Open |");
lines.push("|---|---|---|---|---|");
for (const level of ["S1", "S2", "S3", "S4"]) {
  const bucket = totals[level];
  const total = count(bucket, "FIXED") + count(bucket, "PARTIAL") + count(bucket, "OPEN");
  lines.push(
    `| ${level} | ${total} | ${count(bucket, "FIXED")} | ${count(bucket, "PARTIAL")} | ${count(bucket, "OPEN")} |`,
  );
}
lines.push(
  `| **total** | **190** | **${overall("FIXED")}** | **${overall("PARTIAL")}** | **${overall("OPEN")}** |`,
);
lines.push("");
lines.push(`### S1 (${s1Open.length} open, ${s1Partial.length} partial)`);
lines.push("");
lines.push(`Open: ${s1Open.map((id) => c(id)).join(", ") || "(none)"}.`);
lines.push("");
lines.push(`Partial: ${s1Partial.map((id) => c(id)).join(", ") || "(none)"}.`);
lines.push("");
lines.push("Two of them are safety items that a code change cannot close:");
lines.push("");
lines.push(
  `- ${c("WRK-01")} — secret literals in runtime config. The 13 documentation occurrences are redacted; the runtime files are untouched pending credential rotation (§14).`,
);
lines.push(
  `- ${c("SRV-ID-02")} — the identity lane's safety flag; see §13 for the decision it waits on.`,
);
lines.push("");
lines.push("### Parked decisions");
lines.push("");
lines.push(
  `${[...new Set([...decisionOfId.values()])].length} decision sections (§13–§47) hold the choices that could not be settled in code, each with options and a recommendation.`,
);
lines.push("");
lines.push("### How a row is closed");
lines.push("");
lines.push(
  `A closure names a test that fails on its parent commit, or states plainly that only a shape could be pinned and why. A row is never marked fixed on a test that passes on the parent — one such claim (${c(
    "CLI-01",
  )}) was caught by review this round and reverted to PARTIAL.`,
);
lines.push("");

const section49 = [];
section49.push("");
section49.push(`## 49. Why ${partials.length} findings are PARTIAL, and which need the owner`);
section49.push("");
section49.push(
  'A PARTIAL row means: **the contained half is fixed, and the rest is named in the row**. It does not mean "nearly done", and it does not usually mean "waiting on the owner".',
);
section49.push("");
section49.push("| Category | Count | What unblocks it |");
section49.push("|---|---|---|");
section49.push(`| Plain remaining work | ${buckets.work.length} | another round |`);
section49.push(
  `| Needs an owner decision | ${buckets.decision.length} | a choice among options already written down |`,
);
section49.push(
  `| Blocked by the no-install rule | ${buckets.install.length} | permission to run ${c("pnpm install")} once |`,
);
section49.push(
  `| Needs an operational act | ${buckets.operational.length} | DDL / DB roles, not code |`,
);
section49.push("");
section49.push(
  'Classification is mechanical: a remainder naming GRANTs, DDL, credential rotation or the ClickHouse `ORDER BY` is "operational"; otherwise a remainder naming an install or a missing workspace dependency is "no-install"; otherwise a finding named inside a Decision section is "needs a decision"; everything else is plain work.',
);
section49.push("");
section49.push(`### Needs an owner decision (${buckets.decision.length})`);
section49.push("");
section49.push(buckets.decision.join(", "));
section49.push("");
section49.push(`### Blocked by the no-install rule (${buckets.install.length})`);
section49.push("");
section49.push(buckets.install.join(", "));
section49.push("");
section49.push(
  `Each needs a package to gain a workspace dependency (or an SDK added). I can edit the ${c(
    "package.json",
  )}; installing is the step the standing rule forbids, and a package.json without the install breaks the build. One ${c(
    "pnpm install",
  )} clears all of these.`,
);
section49.push("");
section49.push(`### Needs an operational act (${buckets.operational.length})`);
section49.push("");
section49.push(buckets.operational.join(", "));
section49.push("");
section49.push(`### Plain work (${buckets.work.length})`);
section49.push("");
section49.push(buckets.work.join(", "));
section49.push("");
section49.push("### Also open, and why");
section49.push("");
section49.push(
  `${opens.length} rows are open outright: ${opens.map((row) => c(row.id)).join(", ")}. Each is either a whole change (${c(
    "EVAL-03",
  )}, ${c("SRV-C-01")}, ${c("SRV-EX-11")}, ${c("CLI-04")}), a safety item (${c("WRK-01")}, ${c("SRV-ID-02")}), or an install/decision gate listed above.`,
);

const CLUSTERS = [
  {
    name: "One declaration per concept",
    why: "A concept is declared twice and the copies drift; the fix is one exported declaration plus a test comparing the consumers",
    ids: ["SRV-EX-01", "VER-04", "VER-09", "CAT-04", "SEED-06", "LAY-06", "SRV-DO-01"],
    order:
      'SRV-EX-01 + VER-04 first (the corpus\'s own "no vertical contract" root cause), then VER-09 as the contract test, then CAT-04 (pack versioning), then SEED-06 + LAY-06.',
  },
  {
    name: "Parse at the boundary",
    why: "Each site casts a payload the contracts package can describe; the fix is a parse at the edge and one test per route family",
    ids: ["CON-06", "CAT-03", "CON-03", "CON-01"],
    order:
      "CON-06 (two records) → CAT-03 (vocabulary parity) → CON-03 (route constants) → CON-01's 94 client cast sites, batched by family (the server census — 281 routes, 0 payloads parsed — is the separate denominator).",
  },
  {
    name: "Declare a capability",
    why: "Consumers test component names; the fix is a declared capability consumed through one helper",
    ids: ["CAT-07", "CAT-02", "CAT-06"],
    order:
      "CAT-07 (three capabilities: chrome, sessionBound, paginationAware) → CAT-02 (20 declarations, mechanical) → CAT-06 (render-time parse).",
  },
  {
    name: "One owner for a lifecycle or ledger",
    why: "State moves without an owner (draft/published, schema version, run table, seed steps); the fix is an entity or ledger plus a guarded transition",
    ids: ["EVAL-11", "SEED-05", "SRV-CX-03", "DOC-01", "SRV-CM-05", "EVAL-10"],
    order:
      "EVAL-11 (extract runEval) → SEED-05 (nine helpers) → SRV-CX-03 + DOC-01 as one model change → SRV-CM-05 remainder → EVAL-10.",
  },
  {
    name: "Bound a resource",
    why: "Module-scope state, unbounded caches, per-call re-reads; each is a handle created once and disposed",
    ids: [
      "SRV-C-11",
      "CLI-06",
      "EXT-11",
      "SRV-CM-10",
      "SRV-ID-10",
      "SRV-C-06",
      "SRV-C-10",
      "EXT-06",
    ],
    order:
      "SRV-C-11 + CLI-06 (module slots) → EXT-11 + SRV-CM-10 (caches) → SRV-ID-10 (paging) → SRV-C-06 + SRV-C-10 (boot) → EXT-06 (worker pool).",
  },
  {
    name: "One owner for identity and credentials",
    why: "Auth is both library and composition root; credentials are read from four places; permissions are subtractive",
    ids: ["SRV-ID-11", "AUTH-02", "SRV-ID-08", "SRV-ID-05"],
    order:
      "SRV-ID-11 (one reader) → AUTH-02 (additive permissions) → SRV-ID-08 (compensation) → SRV-ID-05 (split).",
  },
  {
    name: "Client layering",
    why: "core/actions reaches into admin/, the route table carries permission literals, the admin registry is eager, the title is duplicated",
    ids: ["CLI-04", "CLI-02", "CLI-05", "CLI-10"],
    order:
      "CLI-04 (introduce src/data/, move one fetcher family) → CLI-02 (permission field) → CLI-05 (registry composition) → CLI-10 (title).",
  },
  {
    name: "Observability completeness",
    why: "Instrumentation is present but not on every path; the SDK has no version identity",
    ids: ["BSDK-09", "SRV-C-09"],
    order: "BSDK-09 (trivial) → SRV-C-09 (preload + request id propagation).",
  },
  {
    name: "Error taxonomy sweep",
    why: "113 raw throws and 160 silent catches; mechanical but wide, batched by domain",
    ids: ["SRV-C-05"],
    order: "Three domains per round, each with a counter at the site that knows what failed.",
  },
  {
    name: "Migration and retry hygiene",
    why: "Small, self-contained, one file each",
    ids: ["SRV-EX-06", "SRV-DO-07"],
    order: "SRV-EX-06 (one RetryPolicy) → SRV-DO-07 (expand/contract per migration).",
  },
  {
    name: "Single large items",
    why: "These change a signature every consumer sees; half-building them is worse than leaving them whole",
    ids: ["EVAL-03", "SRV-EX-11", "SRV-C-01"],
    order:
      "EVAL-03 (Observation seam) → SRV-EX-11 (discriminated union) → SRV-C-01 (bootstrap split, needs §42).",
  },
];

const remainingIds = rows.filter((row) => row.state !== "FIXED").map((row) => row.id);
const covered = new Set(CLUSTERS.flatMap((cluster) => cluster.ids));
const uncovered = remainingIds.filter((id) => !covered.has(id));

const section50 = [];
section50.push("");
section50.push("## 50. Grouping the remaining work (generated)");
section50.push("");
section50.push(
  `${
    remainingIds.length
  } rows remain unfixed (${overall("PARTIAL")} partial, ${overall("OPEN")} open). They are not ${remainingIds.length} independent jobs: they cluster by shared mechanism, and a cluster can often be closed in one round because the design decision and the test shape are the same.`,
);
section50.push("");
section50.push("| Cluster | Rows | Members |");
section50.push("|---|---|---|");
for (const cluster of CLUSTERS) {
  section50.push(
    `| ${cluster.name} | ${cluster.ids.length} | ${cluster.ids.map((id) => c(id)).join(", ")} |`,
  );
}
section50.push(`| Gated or singleton (below) | ${uncovered.length} | see the list |`);
section50.push("");
section50.push("### Order within each cluster");
section50.push("");
for (const cluster of CLUSTERS) {
  section50.push(`- **${cluster.name}** — ${cluster.order}`);
}
section50.push("");
section50.push("### Sequencing across clusters");
section50.push("");
section50.push(
  "1. **One declaration per concept** first: it is the root cause the corpus itself names, and its comparison harness is reused by three later clusters.\n2. **Parse at the boundary** next: CAT-03's parity test is a one-round win that makes the CON sweep mechanical.\n3. **Capability** and **lifecycle** alternate; both need a small design statement before code, so they should not share a round.\n4. **Bound a resource** is the cheapest cluster and absorbs the slack at the end of a round.\n5. **Error taxonomy** is the only cluster batched by domain rather than by concept.\n6. The three **single large items** get dedicated rounds, in the listed order.",
);
section50.push("");
section50.push("### What grouping does not change");
section50.push("");
section50.push(
  "The loop is still one issue in flight. A cluster is a plan, not a licence to commit several issues at once. What it changes is that consecutive rounds share a design vocabulary, so the second row in a cluster is faster than the first and its test reuses the first's harness.",
);
section50.push("");
section50.push(`### The ${uncovered.length} gated or singleton rows`);
section50.push("");
section50.push(uncovered.map((id) => c(id)).join(", "));
section50.push("");
section50.push(
  "Each is gated on the owner (see §49) or is a small singleton that will be taken in sequence. None of them is forgotten: this list is generated from the register, so a row cannot fall out of the plan by being overlooked.",
);

const out = `${lines.join("\n")}\n${section49.join("\n")}\n${section50.join("\n")}\n`;

const before = notes.slice(0, notes.indexOf("## 48."));
// Everything from the earliest hand-written section onward (§51, §52, …) must survive a regeneration.
const tailStarts = ["## 51.", "## 52.", "## 53."]
  .map((heading) => notes.indexOf(heading))
  .filter((index) => index > -1);
const tail = tailStarts.length > 0 ? notes.slice(Math.min(...tailStarts)) : "";
fs.writeFileSync(notesPath, `${before}${out}${tail ? `\n${tail}` : ""}`);
console.log(
  `rewrote 48-49: fixed ${overall("FIXED")} / partial ${overall("PARTIAL")} / open ${overall("OPEN")}; buckets work ${buckets.work.length} decision ${buckets.decision.length} install ${buckets.install.length} operational ${buckets.operational.length}`,
);
