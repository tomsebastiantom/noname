#!/usr/bin/env node
/**
 * Documentation-site freshness and integrity check.
 *
 * The site is a curated claim about the code. This script keeps the claim
 * honest by failing when a page drifts away from the repository:
 *
 *   1. metadata      every page declares title/status/owner/last_verified
 *   2. staleness     last_verified older than MAX_AGE_DAYS (default 90)
 *   3. drift         a page's source_paths changed after last_verified
 *   4. anchors       every frontmatter source_paths entry exists
 *   5. cited paths   every `packages/...` style path mentioned in the body exists
 *   6. links         every relative markdown link resolves
 *   7. navigation    every page is in sidebars.ts, every sidebar id is a page
 *
 * Usage:
 *   node scripts/check-docs-site.mjs               # human report, exit 1 on error
 *   node scripts/check-docs-site.mjs --json        # aggregate report
 *   MAX_AGE_DAYS=30 node scripts/check-docs-site.mjs
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCS_DIR = join(ROOT, "apps", "docs", "docs");
const SIDEBAR_FILE = join(ROOT, "apps", "docs", "sidebars.ts");
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS ?? 90);
const REQUIRED_FIELDS = ["title", "status", "owner", "last_verified"];
const CITE_PREFIXES = /^(packages|apps|scripts|deploy|config|docs)\//;
const JSON_OUTPUT = process.argv.includes("--json");

/** @typedef {{ level: "error" | "warn" | "info"; check: string; page?: string; message: string }} Finding */

const findings = [];
const add = (level, check, message, page) => findings.push({ level, check, message, page });

function findPages(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findPages(full));
    else if ([".md", ".mdx"].includes(extname(entry.name))) out.push(full);
  }
  return out.sort();
}

const toPosix = (value) => value.split(sep).join("/");
const pageId = (file) => toPosix(relative(DOCS_DIR, file)).replace(/\.mdx?$/, "");
const rel = (file) => toPosix(relative(ROOT, file));

/** Minimal frontmatter reader: scalars plus `- item` lists. */
function readFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { data: {}, body: text, present: false };

  const data = {};
  let listKey = null;
  for (const rawLine of match[1].split(/\r?\n/)) {
    const item = rawLine.match(/^\s*-\s+(.+?)\s*$/);
    if (item && listKey) {
      data[listKey].push(item[1].replace(/^["']|["']$/g, ""));
      continue;
    }
    const pair = rawLine.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!pair) continue;
    const [, key, rawValue] = pair;
    if (rawValue === "") {
      listKey = key;
      data[key] = [];
      continue;
    }
    listKey = null;
    data[key] = rawValue.replace(/^["']|["']$/g, "");
  }
  return { data, body: text.slice(match[0].length), present: true };
}

/** Latest commit timestamp per repository path, in one git call. */
function latestCommitTimes(paths) {
  const map = new Map();
  if (paths.length === 0) return { map, ok: true };
  try {
    const output = execFileSync("git", ["log", "--format=@@%ct", "--name-only", "--", ...paths], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    let stamp = 0;
    for (const line of output.split(/\r?\n/)) {
      if (line.startsWith("@@")) {
        stamp = Number(line.slice(2));
        continue;
      }
      if (!line.trim() || !stamp) continue;
      const key = toPosix(line.trim());
      if (stamp > (map.get(key) ?? 0)) map.set(key, stamp);
    }
  } catch {
    return { map, ok: false };
  }
  return { map, ok: true };
}

function checkDrift(pages, commitTimes) {
  for (const { data, page } of pages) {
    const cited = data.source_paths ?? [];
    if (!Array.isArray(cited) || cited.length === 0 || !data.last_verified) continue;

    const verifiedUntil = Date.parse(`${data.last_verified}T23:59:59Z`);
    let newest = 0;
    let newestPath = "";
    for (const [path, stamp] of commitTimes) {
      const hit = cited.some((entry) => path === entry || path.startsWith(`${entry}/`));
      if (hit && stamp > newest) {
        newest = stamp;
        newestPath = path;
      }
    }
    if (newest > verifiedUntil) {
      const lateDays = Math.ceil((newest - verifiedUntil) / 86_400_000);
      add(
        "warn",
        "drift",
        `code changed ${lateDays} day(s) after last_verified (${newestPath})`,
        page,
      );
    }
  }
}
const exists = (repoPath) => existsSync(join(ROOT, repoPath));
const daysSince = (isoDate) =>
  Math.floor((Date.now() - Date.parse(`${isoDate}T00:00:00Z`)) / 86_400_000);

function checkMetadata(file, page, data, present) {
  if (!present) {
    add("error", "metadata", "no frontmatter", page);
    return null;
  }
  for (const field of REQUIRED_FIELDS) {
    if (!data[field]) add("error", "metadata", `missing \`${field}\``, page);
  }
  if (!data.last_verified) return null;
  const age = daysSince(data.last_verified);
  if (Number.isNaN(age)) {
    add("error", "metadata", `unparseable last_verified: ${data.last_verified}`, page);
    return null;
  }
  if (age > MAX_AGE_DAYS * 2) {
    add("error", "staleness", `verified ${age} days ago (${data.last_verified})`, page);
  } else if (age > MAX_AGE_DAYS) {
    add("warn", "staleness", `verified ${age} days ago (${data.last_verified})`, page);
  }
  return file;
}

function checkSourcePaths(data, page) {
  const paths = data.source_paths ?? [];
  if (!Array.isArray(paths) || paths.length === 0) {
    add("info", "anchors", "no source_paths: claims cannot be traced to code", page);
    return;
  }
  for (const cited of paths) {
    if (!exists(cited)) add("error", "anchors", `source_paths entry missing: ${cited}`, page);
  }
}

function checkCitedPaths(body, page) {
  const seen = new Set();
  /** @type {string[]} */
  const tokens = [];
  for (const match of body.matchAll(/`([^`\n]+)`/g)) tokens.push(match[1]);
  for (const match of body.matchAll(/```[a-z]*\r?\n([\s\S]*?)```/g)) {
    for (const line of match[1].split(/\r?\n/)) tokens.push(line.trim());
  }

  for (const raw of tokens) {
    const token = raw
      .trim()
      .replace(/[.,;:)]+$/, "")
      .replace(/:\d+(-\d+)?$/, "");
    if (!CITE_PREFIXES.test(token)) continue;
    if (/[*<>{}|\s]|\.\.\./.test(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    if (!exists(token)) add("error", "cited-path", `cited path does not exist: ${token}`, page);
  }
}

function checkLinks(file, body, page) {
  for (const match of body.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const href = match[1];
    if (/^(https?:|mailto:|#)/.test(href)) continue;

    const [pathPart] = href.split("#");
    if (!pathPart) continue;

    if (pathPart.startsWith("/docs/")) {
      const id = pathPart.replace(/^\/docs\//, "").replace(/\/$/, "");
      if (!exists(join(DOCS_DIR, `${id}.md`)) && !exists(join(DOCS_DIR, `${id}.mdx`))) {
        add("error", "links", `site link target missing: ${href}`, page);
      }
      continue;
    }
    if (pathPart.startsWith("/")) continue;

    const target = resolve(dirname(file), pathPart);
    const candidates = [target, `${target}.md`, `${target}.mdx`, join(target, "index.md")];
    if (!candidates.some((candidate) => existsSync(candidate))) {
      add("error", "links", `relative link target missing: ${href}`, page);
    }
  }
}

function checkNavigation(sidebarText, pages) {
  const ids = new Set(pages.map((file) => pageId(file)));
  const sidebarIds = new Set(
    [...sidebarText.matchAll(/"([a-z0-9][\w./-]*)"/gi)]
      .map((match) => match[1])
      .filter((value) => value.includes("/") && !value.endsWith(".css") && !value.endsWith(".ts")),
  );

  for (const page of pages) {
    const id = pageId(page);
    if (id === "index") continue;
    if (!sidebarIds.has(id))
      add("warn", "navigation", "page is not reachable from sidebars.ts", id);
  }
  for (const id of sidebarIds) {
    if (!ids.has(id)) add("error", "navigation", "sidebar entry has no page", id);
  }
}

const pages = findPages(DOCS_DIR);
if (pages.length === 0) {
  console.error(`No pages found under ${rel(DOCS_DIR)}`);
  process.exit(1);
}

const parsed = [];
for (const file of pages) {
  const page = pageId(file);
  const text = readFileSync(file, "utf8");
  const { data, body, present } = readFrontmatter(text);
  checkMetadata(file, page, data, present);
  checkSourcePaths(data, page);
  checkCitedPaths(body, page);
  checkLinks(file, body, page);
  parsed.push({ file, page, data });
}

checkDrift(
  parsed,
  (() => {
    const result = latestCommitTimes([
      ...new Set(
        parsed.flatMap(({ data }) => (Array.isArray(data.source_paths) ? data.source_paths : [])),
      ),
    ]);
    if (!result.ok) {
      add("info", "drift", "skipped: `git log` could not be run in this environment");
    }
    return result.map;
  })(),
);

const sidebarText = existsSync(SIDEBAR_FILE) ? readFileSync(SIDEBAR_FILE, "utf8") : "";
if (!sidebarText) add("error", "navigation", "sidebars.ts not found");
else checkNavigation(sidebarText, pages);

const STRICT = process.argv.includes("--strict");
const byLevel = (level) => findings.filter((finding) => finding.level === level);
const errors = byLevel("error");
const warnings = byLevel("warn");
const infos = byLevel("info");

function print(groups) {
  for (const finding of groups) {
    const where = finding.page ? `${finding.page} ` : "";
    console.log(
      `${finding.level.toUpperCase().padEnd(5)} [${finding.check}] ${where}— ${finding.message}`,
    );
  }
}

if (JSON_OUTPUT) {
  console.log(
    JSON.stringify(
      {
        pages: pages.length,
        maxAgeDays: MAX_AGE_DAYS,
        counts: { error: errors.length, warn: warnings.length, info: infos.length },
        findings,
      },
      null,
      2,
    ),
  );
} else {
  print([...errors, ...warnings, ...infos]);
  const summary = [
    `pages: ${pages.length}`,
    `errors: ${errors.length}`,
    `warnings: ${warnings.length}`,
    `notes: ${infos.length}`,
    `staleness budget: ${MAX_AGE_DAYS} days`,
  ].join("  ·  ");
  console.log(`\n${summary}`);
}

process.exit(errors.length > 0 || (STRICT && warnings.length > 0) ? 1 : 0);
