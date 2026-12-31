/**
 * Mechanical half of the progress-cleanup skill. The agent decides; this script finds, checks and moves.
 *
 *   scan    read-only: writes scan.md (facts) and a plan.json skeleton to .dsh/scratch/progress-cleanup/
 *   check   read-only: fails until plan.json and coordinator.new.md are complete and consistent
 *   apply   moves the text byte for byte; needs a passing check and the recorded decision in plan.json
 *   verify  proves that every byte is in the planned archive and that every open item has a home
 *
 * All paths are fixed. Values taken from plan.json are matched against strict patterns before use.
 */
import { execFile } from "node:child_process";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const DIR = "docs/progress";
const LEDGER = `${DIR}/coordinator.md`;
const REGISTER = `${DIR}/discoveries.md`;
const SNAPSHOTS = `${DIR}/run-state-snapshots`;
const WORK = ".dsh/scratch/progress-cleanup";
const PLAN = `${WORK}/plan.json`;
const DRAFT = `${WORK}/coordinator.new.md`;
const SCAN = `${WORK}/scan.md`;
const MAX_DRAFT_LINES = 120;
/** An unnamed lane file older than this is listed by name only; its state line is almost always stale. */
const RECENT_DAYS = 7;

const ARCHIVE_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;
const RUN_ID = /\d{4}-\d{2}-\d{2}-[a-z][a-z0-9-]*[a-z0-9]/;
const SHA = /\b[0-9a-f]{7,40}\b/g;
const DOC_PATH = /\bdocs\/[\w./-]+\.\w+/g;
const D_ROW = /\bD-\d{3}\b/g;
const OPEN_WORDS =
  /\bowed\b|\bpending\b|\bblocked\b|\bdeferred\b|\bunverified\b|\bnot (?:yet|run|walked|live|met|exercised|merged|pushed)\b|\bstill open\b|\bremains? open\b|\bfollow-?ups?\b|\bresiduals?\b|\bTODO\b|\bOPEN\b|\bowner decision\b|\bawaiting\b|\bunstable\b|environment-owed/i;
const LANE_UNFINISHED =
  /\bowed\b|\bpending\b|\bawaiting\b|\bpartial\b|\bblocked\b|\bbuilding\b|\bin flight\b|\bnot (?:yet|run|merged|pushed)\b|\breview\b/i;

const abs = (path) => join(ROOT, path);
const text = (path) => readFile(abs(path), "utf8");
const exists = (path) =>
  access(abs(path)).then(
    () => true,
    () => false,
  );

async function git(...args) {
  const { stdout } = await run("git", ["-C", ROOT, ...args], { maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  return stdout;
}
const gitText = async (...args) => (await git(...args)).toString("utf8").trim();
const gitOk = (...args) =>
  git(...args).then(
    () => true,
    () => false,
  );

/** Splits on \n only. A lone \r or form feed is text here, although many tools treat it as a line break. */
function splitLines(buffer) {
  const lines = [];
  for (let start = 0; start < buffer.length; ) {
    const newline = buffer.indexOf(10, start);
    const end = newline === -1 ? buffer.length : newline + 1;
    lines.push(buffer.subarray(start, end));
    start = end;
  }
  return lines;
}

const clip = (value, size) => {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, "?").trim();
  return clean.length > size ? `${clean.slice(0, size)}…` : clean;
};

/** A block starts at a heading or at a "> **... RUN ..." marker. Headings inside code fences do not count. */
function findBlocks(lines) {
  const blocks = [];
  let fenced = false;
  lines.forEach((line, index) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const heading = !fenced && /^#{1,6} /.test(line);
    const marker = /^> \*\*[^*]*\bRUN\b/.test(line);
    if (heading || marker) blocks.push({ line: index + 1, title: line, runId: line.match(RUN_ID)?.[0] ?? null });
  });
  return blocks;
}

/** Status of each D-nnn, from its table row or its "## D-nnn" section. The table row wins when both exist. */
function registerStatus(register) {
  const status = new Map();
  const read = (value) => value.match(/\b(OPEN|PROMOTED|CLOSED|SKIPPED)\b/g)?.at(-1) ?? "UNKNOWN";
  for (const part of register.split(/^(?=## )/m)) {
    const id = part.match(/^## (D-\d{3})\b/)?.[1];
    if (id) status.set(id, read(part));
  }
  for (const line of register.split("\n")) {
    const id = line.match(/^\| \**(D-\d{3})\b/)?.[1];
    if (id) status.set(id, line.split(" | ").at(-1).match(/\b(OPEN|PROMOTED|CLOSED|SKIPPED)\b/)?.[0] ?? "UNKNOWN");
  }
  return status;
}

/** Lane files the ledger may not know about: changed after its last commit, or recent, unnamed and unfinished. */
async function findLaneFiles(base, ledgerCommit, ledgerText) {
  const changed = new Set((await gitText("diff", "--name-only", ledgerCommit, base, "--", DIR)).split("\n"));
  const skip = /^(coordinator.*|discoveries|COORDINATION-STATUS|LIVE-WALKS|WALKS|README|TEMPLATE)\.md$/;
  const cutoff = Number(await gitText("log", "-1", "--format=%ct", base)) - RECENT_DAYS * 86_400;
  const found = [];
  const older = [];
  for (const name of (await readdir(abs(DIR))).sort()) {
    if (!name.endsWith(".md") || skip.test(name)) continue;
    const head = (await text(`${DIR}/${name}`)).split("\n").slice(0, 15);
    const state = head.find((line) => /\*\*(State|Status):?\*\*/i.test(line)) ?? "";
    const isChanged = changed.has(`${DIR}/${name}`);
    const id = name.match(/^L(?:OC)?\d+/)?.[0] ?? name.slice(0, -3);
    const named = new RegExp(`\\b${id.replaceAll(".", "\\.")}\\b`).test(ledgerText);
    if (isChanged || (!named && LANE_UNFINISHED.test(state))) {
      if (!isChanged && Number(await gitText("log", "-1", "--format=%ct", base, "--", `${DIR}/${name}`)) < cutoff) {
        older.push(name);
        continue;
      }
      const grep = `--grep=(^|[^A-Za-z0-9])${id.replaceAll(".", "\\.")}([^A-Za-z0-9]|$)`;
      const latest = ["log", "-1", "--format=%h %s", "-E", grep];
      const commit = (await gitText(...latest, "--grep=^merge", "--all-match", base)) || (await gitText(...latest, base));
      found.push({ name, why: isChanged ? "changed later" : "not in ledger", commit: clip(commit, 90), state: clip(state, 160) });
    }
  }
  return { found, older };
}

async function gather() {
  const base = await gitText("rev-parse", "HEAD");
  const buffers = splitLines(await git("show", `${base}:${LEDGER}`));
  const lines = buffers.map((buffer) => buffer.toString("utf8").replace(/\n$/, ""));
  const ledgerCommit = await gitText("log", "-1", "--format=%H", base, "--", LEDGER);
  const lanes = await findLaneFiles(base, ledgerCommit, lines.join("\n"));
  return {
    base,
    buffers,
    lines,
    ledgerCommit,
    blocks: findBlocks(lines),
    hits: lines.flatMap((line, index) => (OPEN_WORDS.test(line) ? [index + 1] : [])),
    laneFiles: lanes.found,
    olderLaneFiles: lanes.older,
    register: registerStatus(await text(REGISTER)),
  };
}

async function scan() {
  const facts = await gather();
  const { base, lines, ledgerCommit, blocks, hits, laneFiles, register } = facts;
  const out = [];
  const add = (...rows) => out.push(...rows);

  add("# Scan of coordinator.md", "", "Generated. Facts only; every judgement is yours.", "");
  add(`- base: ${base}`);
  add(`- ledger last changed: ${await gitText("log", "-1", "--format=%h %cI %s", ledgerCommit)}`);
  add(`- commits on the branch since then: ${await gitText("rev-list", "--count", `${ledgerCommit}..${base}`)}`);
  add(`- lines: ${lines.length} · blocks: ${blocks.length} · open-word lines: ${hits.length}`);
  // eslint-disable-next-line no-control-regex
  const control = lines.filter((line) => /[\u0000-\u0008\u000b-\u001f\u007f]/.test(line)).length;
  add(`- lines with control characters: ${control} (retyping loses them; only \`apply\` may move text)`, "");

  add("## Blocks", "", "| Line | Run id in title | Title |", "|---|---|---|");
  for (const block of blocks) add(`| ${block.line} | ${block.runId ?? ""} | ${clip(block.title, 130).replaceAll("|", "/")} |`);

  add("", "## Closure evidence (snapshots)", "", "| File | run | state |", "|---|---|---|");
  for (const name of (await exists(SNAPSHOTS)) ? (await readdir(abs(SNAPSHOTS))).sort() : []) {
    if (!name.endsWith(".json")) continue;
    let snapshot = {};
    try {
      snapshot = JSON.parse((await text(`${SNAPSHOTS}/${name}`)).replace(/^\uFEFF/, ""));
    } catch (cause) {
      snapshot = { state: `unreadable: ${clip(String(cause), 60)}` };
    }
    add(`| ${SNAPSHOTS}/${name} | ${clip(String(snapshot.run ?? ""), 60)} | ${clip(String(snapshot.state ?? ""), 60)} |`);
  }
  add("", "## Closure evidence (documents)", "");
  const closures = (await gitText("ls-files", "docs")).split("\n").filter((path) => /CLOSURE[^/]*\.md$/.test(path));
  for (const path of closures) add(`- ${path}`);

  add("", "## Lane files to account for", "", "| File | Why | Latest merge, or else latest commit, that names it | State line (may be stale) |", "|---|---|---|---|");
  for (const lane of laneFiles) add(`| ${lane.name} | ${lane.why} | ${lane.commit.replaceAll("|", "/")} | ${lane.state.replaceAll("|", "/")} |`);

  add("", `Older than ${RECENT_DAYS} days, unnamed in the ledger, no item needed: ${facts.olderLaneFiles.join(", ") || "none"}`);

  add("", "## Commits newer than the ledger", "");
  for (const line of (await gitText("log", "--format=%h %cs %s", `${ledgerCommit}..${base}`)).split("\n")) if (line) add(`- ${clip(line, 130)}`);

  add("", "## D-rows named in the ledger, or open", "", "| Row | Register says | Latest commit that names it |", "|---|---|---|");
  const named = new Set(lines.join("\n").match(D_ROW) ?? []);
  for (const [id, status] of [...register].sort()) {
    if (!named.has(id) && status !== "OPEN") continue;
    const commit = await gitText("log", "-1", "--format=%h %s", `--grep=${id}`, base);
    add(`| ${id} | ${status} | ${clip(commit, 100).replaceAll("|", "/")} |`);
  }

  add("", "## Open-word lines", "", "Clipped. Read the full line in the ledger before you judge it.", "");
  for (const line of hits) add(`- ${line}: ${clip(lines[line - 1], 170)}`);

  await mkdir(abs(WORK), { recursive: true });
  await writeFile(abs(SCAN), `${out.join("\n")}\n`);

  let planNote = "kept your existing plan.json";
  if (!(await exists(PLAN))) {
    const starts = [];
    for (const block of blocks) {
      if (block.runId && block.runId !== starts.at(-1)?.names) starts.push({ line: block.line, names: block.runId });
    }
    if (starts.length === 0) starts.push({ line: 1, names: "" });
    starts[0].line = 1;
    const sections = starts.map((start, index) => ({
      lines: `${start.line}-${(starts[index + 1]?.line ?? lines.length + 1) - 1}`,
      archive: "TODO",
      state: "TODO",
      proof: "",
      hint: `title names ${start.names || "no run"}; split it if other work is inside`,
    }));
    await writeFile(abs(PLAN), `${JSON.stringify({ base, approved: "", sections, items: [] }, null, 2)}\n`);
    planNote = "wrote a plan.json skeleton";
  }
  console.log(`OK: wrote ${SCAN}; ${planNote}`);
  console.log(`${lines.length} lines, ${blocks.length} blocks, ${hits.length} open-word lines, ${laneFiles.length} lane files`);
}

/** Proof must point at something real: a commit in the base history, a tracked document, or a ledger line. */
async function proofError(proof, base, lineCount) {
  if (typeof proof !== "string" || proof.trim() === "") return "has no proof";
  for (const path of proof.match(DOC_PATH) ?? []) {
    if (path.includes("..") || !(await gitOk("cat-file", "-e", `${base}:${path}`))) return `cites ${path}, which does not exist`;
  }
  const withoutPaths = proof.replace(DOC_PATH, "");
  const shas = (withoutPaths.match(SHA) ?? []).filter((sha) => /[a-f]/.test(sha) || sha.length === 40);
  for (const sha of shas) {
    if (!(await gitOk("merge-base", "--is-ancestor", sha, base))) return `cites ${sha}, which is not in the history of HEAD`;
  }
  const cited = [...withoutPaths.matchAll(/\bline (\d+)\b/g)].map((match) => Number(match[1]));
  if (cited.some((line) => line < 1 || line > lineCount)) return "cites a line outside the ledger";
  if (shas.length + cited.length + (proof.match(DOC_PATH) ?? []).length === 0) {
    return "proof needs a commit SHA, a docs/ path or `line N`";
  }
  return null;
}

async function readPlan() {
  if (!(await exists(PLAN))) throw new Error(`${PLAN} is missing; run scan first`);
  const plan = JSON.parse(await text(PLAN));
  if (!Array.isArray(plan.sections) || !Array.isArray(plan.items)) throw new Error("plan.json needs sections[] and items[]");
  if (!/^[0-9a-f]{40}$/.test(plan.base ?? "")) throw new Error("plan.json has no valid base");
  const sections = plan.sections.map((section) => {
    const match = /^(\d+)-(\d+)$/.exec(section.lines ?? "");
    return { ...section, from: Number(match?.[1] ?? 0), to: Number(match?.[2] ?? 0) };
  });
  return { ...plan, sections };
}

async function findProblems(plan, facts) {
  const { base, lines, hits, laneFiles, register, blocks } = facts;
  const problems = [];
  const fail = (message) => problems.push(message);

  // Sections: every ledger line in exactly one section, each with a home and a proven state.
  const owner = new Map();
  for (const section of plan.sections) {
    const name = `section ${section.lines}`;
    if (section.from < 1 || section.to < section.from || section.to > lines.length) {
      fail(`${name}: bad range; use "from-to" inside 1-${lines.length}`);
      continue;
    }
    for (let line = section.from; line <= section.to; line += 1) {
      if (owner.has(line)) {
        fail(`${name}: line ${line} is already in section ${owner.get(line).lines}`);
        break;
      }
      owner.set(line, section);
    }
    const validArchive = ARCHIVE_ID.test(section.archive ?? "");
    if (!validArchive) fail(`${name}: archive must look like 2026-12-24-some-run`);
    if (!["active", "finished", "unclear"].includes(section.state)) fail(`${name}: state must be active, finished or unclear`);
    if (section.state === "finished") {
      const error = await proofError(section.proof, base, lines.length);
      if (error) fail(`${name}: finished, but ${error}`);
    }
    const other = blocks.find(
      (block) => block.line >= section.from && block.line <= section.to && block.runId && block.runId !== section.archive,
    );
    if (validArchive && other && !section.note) {
      fail(`${name}: line ${other.line} names run ${other.runId}, not ${section.archive}; split it, or explain in "note"`);
    }
  }
  const uncovered = lines.flatMap((_, index) => (owner.has(index + 1) ? [] : [index + 1]));
  if (uncovered.length > 0) fail(`${uncovered.length} ledger lines are in no section, first: ${uncovered[0]}`);

  // Items: every open-word line and every listed lane file needs a decision.
  const draft = (await exists(DRAFT)) ? await text(DRAFT) : "";
  const doneLines = new Set();
  const doneFiles = new Set();
  const ids = new Set();
  for (const [index, item] of plan.items.entries()) {
    const name = `item ${index + 1} (${clip(String(item.what ?? "no text"), 50)})`;
    if (!item.what) fail(`${name}: "what" is empty`);
    const itemLines = item.lines ?? [];
    const itemFiles = item.files ?? [];
    if (itemLines.length + itemFiles.length === 0) fail(`${name}: needs lines[] or files[]`);
    for (const line of itemLines) {
      if (!Number.isInteger(line) || line < 1 || line > lines.length) fail(`${name}: ${line} is not a ledger line number`);
      doneLines.add(line);
    }
    for (const file of itemFiles) doneFiles.add(file);
    const runs = new Set(itemLines.map((line) => owner.get(line)?.archive).filter(Boolean));
    if ((item.result === "done" || item.result === "minor") && runs.size > 1) {
      fail(`${name}: covers several runs (${[...runs].join(", ")}); make one item per run, each with its own proof`);
    }
    for (const row of item.corrects ?? []) {
      if (item.result !== "done" || !register.has(row)) fail(`${name}: "corrects" needs result done and an existing D-nnn row`);
    }

    if (item.result === "done") {
      const error = await proofError(item.proof, base, lines.length);
      if (error) fail(`${name}: done, but ${error}`);
    } else if (item.result === "tracked") {
      const row = String(item.proof ?? "").match(D_ROW)?.[0];
      if (row && !["OPEN", "PROMOTED"].includes(register.get(row))) {
        fail(`${name}: ${row} is ${register.get(row) ?? "missing"} in the register, so it does not track open work`);
      }
      const error = row ? null : await proofError(item.proof, base, lines.length);
      if (error) fail(`${name}: tracked, but ${error}`);
    } else if (item.result === "open" || item.result === "unconfirmed") {
      if (/^O\d+$/.test(item.id ?? "")) {
        ids.add(item.id);
        if (!draft.includes(`| ${item.id} |`)) fail(`${name}: ${item.id} has no row in coordinator.new.md`);
      } else if (!/^D-\d{3}$/.test(item.id ?? "") || item.result === "unconfirmed") {
        fail(`${name}: id must be O<n> (row in coordinator.new.md), or D-nnn for a confirmed defect`);
      } else if (register.has(item.id)) {
        fail(`${name}: ${item.id} already exists; use result "tracked"`);
      }
    } else if (item.result === "not-open" || item.result === "minor") {
      if (!item.why) fail(`${name}: ${item.result} needs "why"`);
    } else {
      fail(`${name}: result must be not-open, minor, done, tracked, open or unconfirmed`);
    }
  }
  const missedLines = hits.filter((line) => !doneLines.has(line));
  if (missedLines.length > 0) fail(`${missedLines.length} open-word lines have no item: ${missedLines.join(", ")}`);
  const missedFiles = laneFiles.filter((lane) => !doneFiles.has(lane.name)).map((lane) => lane.name);
  if (missedFiles.length > 0) fail(`${missedFiles.length} lane files have no item: ${missedFiles.join(", ")}`);
  for (const section of plan.sections.filter((entry) => entry.state === "unclear")) {
    const covered = plan.items.some(
      (item) => item.result === "unconfirmed" && item.lines?.some((line) => line >= section.from && line <= section.to),
    );
    if (!covered) fail(`section ${section.lines}: unclear, so it needs an unconfirmed item that records the question for the owner`);
  }

  // Draft: one page, one current run, one Resume, working links.
  if (draft === "") {
    fail(`${DRAFT} is missing`);
  } else {
    const count = (pattern) => (draft.match(pattern) ?? []).length;
    if (draft.split("\n").length > MAX_DRAFT_LINES) fail(`draft is over ${MAX_DRAFT_LINES} lines; group rows`);
    if (count(/^\*\*Current run:\*\*/gm) !== 1) fail("draft needs exactly one **Current run:** line");
    if (count(/^## Resume$/gm) !== 1 || !/## Resume\n+Next action: .+/.test(draft)) fail("draft needs one ## Resume with a Next action");
    if (/<[a-z][^>\n]*>|\bTODO\b/i.test(draft)) fail("draft still has a <placeholder> or TODO");
    for (const id of draft.match(/(?<=^\| )O\d+(?= \|)/gm) ?? []) if (!ids.has(id)) fail(`draft row ${id} has no item in plan.json`);
    const archives = new Set(plan.sections.map((section) => `coordinator-archive-${section.archive}.md`));
    for (const archive of archives) if (!draft.includes(`(${archive})`)) fail(`draft does not link ${archive}`);
    for (const [, target] of draft.matchAll(/\]\(([^)#\s]+)[^)]*\)/g)) {
      if (/^https?:/.test(target) || archives.has(target)) continue;
      if (!(await exists(join(DIR, target)))) fail(`draft links to ${target}, which does not exist`);
    }
  }
  return problems;
}

async function check() {
  const [plan, facts] = [await readPlan(), await gather()];
  if (plan.base !== facts.base) {
    throw new Error("HEAD moved after the scan. Rename plan.json, run scan again, and copy over what still applies");
  }
  const problems = await findProblems(plan, facts);
  for (const section of plan.sections) {
    const titles = facts.blocks.filter((block) => block.line >= section.from && block.line <= section.to);
    console.log(`${section.lines} -> ${section.archive} [${section.state}] ${titles.length} blocks`);
  }
  const tally = Object.groupBy(plan.items, (item) => item.result ?? "none");
  console.log(`items: ${Object.entries(tally).map(([result, items]) => `${result} ${items.length}`).join(", ") || "none"}`);
  if (problems.length > 0) {
    console.error(`FAIL: ${problems.length} problem(s)`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("OK: the plan is complete. Record the decision; change nothing before it is recorded");
  return { plan, facts };
}

/** Exact content expected in each archive: what it held at base, then each section with a one-line origin note. */
async function expectedArchives(plan) {
  const buffers = splitLines(await git("show", `${plan.base}:${LEDGER}`));
  const archives = new Map();
  for (const section of [...plan.sections].sort((a, b) => a.from - b.from)) {
    const path = `${DIR}/coordinator-archive-${section.archive}.md`;
    if (!archives.has(path)) {
      const old = (await gitOk("cat-file", "-e", `${plan.base}:${path}`)) ? await git("show", `${plan.base}:${path}`) : null;
      archives.set(path, [old ?? Buffer.from(`# Coordinator archive — ${section.archive}\n\nHistory only. Open items are in [coordinator.md](coordinator.md).\n`)]);
    }
    const origin = `\n<!-- coordinator.md @ ${plan.base.slice(0, 8)}, lines ${section.lines} -->\n\n`;
    archives.get(path).push(Buffer.from(origin), ...buffers.slice(section.from - 1, section.to));
  }
  return new Map([...archives].map(([path, parts]) => [path, Buffer.concat(parts)]));
}

async function apply() {
  const { plan } = await check();
  if (typeof plan.approved !== "string" || plan.approved.trim() === "") {
    throw new Error('plan.json "approved" is empty. Record the decision that authorises the move there first');
  }
  const dirty = await gitText("status", "--porcelain", "--", DIR);
  if (dirty !== "") throw new Error(`${DIR} has uncommitted changes:\n${dirty}`);
  for (const [path, content] of await expectedArchives(plan)) await writeFile(abs(path), content);
  await writeFile(abs(LEDGER), await text(DRAFT));
  console.log("OK: moved. Now edit discoveries.md if the plan needs it, then run verify");
}

async function verify() {
  const plan = await readPlan();
  const problems = [];
  const archives = await expectedArchives(plan);
  let bytes = 0;
  for (const [path, content] of archives) {
    const actual = (await exists(path)) ? await readFile(abs(path)) : Buffer.alloc(0);
    if (!actual.equals(content)) problems.push(`${path} is not byte-identical to the planned text`);
    bytes += content.length;
  }
  if ((await text(LEDGER)) !== (await text(DRAFT))) problems.push("coordinator.md differs from the planned draft");
  const register = registerStatus(await text(REGISTER));
  for (const item of plan.items) {
    if (item.result === "open" && item.id?.startsWith("D-") && register.get(item.id) !== "OPEN") {
      problems.push(`${item.id} is not in discoveries.md as OPEN`);
    }
    for (const row of item.corrects ?? []) {
      if (register.get(row) !== "CLOSED") problems.push(`${row} is not CLOSED in discoveries.md, as the plan says`);
    }
  }
  const allowed = new Set([LEDGER, REGISTER, ...archives.keys()]);
  // Only docs/progress: `apply` proved it clean, while unrelated work elsewhere in the checkout is none of our business.
  const changed = (await gitText("diff", "--name-only", plan.base, "--", DIR)).split("\n");
  const added = (await gitText("ls-files", "--others", "--exclude-standard", "--", DIR)).split("\n");
  for (const path of [...changed, ...added]) if (path && !allowed.has(path)) problems.push(`${path} is outside the scope of this skill`);
  if (problems.length > 0) {
    const unique = new Set(problems);
    console.error(`FAIL: ${unique.size} problem(s)`);
    for (const problem of unique) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const before = splitLines(await git("show", `${plan.base}:${LEDGER}`)).length;
  console.log(`OK: ${before} lines are byte-identical in ${archives.size} archive(s), ${bytes} bytes`);
  console.log(`coordinator.md: ${before} -> ${splitLines(await readFile(abs(LEDGER))).length} lines`);
}

const commands = { scan, check, apply, verify };
const command = Object.hasOwn(commands, process.argv[2] ?? "") ? commands[process.argv[2]] : null;
if (!command) {
  console.error("Usage: bun .dsh/skills/progress-cleanup/scripts/cleanup.mjs scan|check|apply|verify");
  process.exit(2);
}
try {
  await command();
} catch (error) {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
