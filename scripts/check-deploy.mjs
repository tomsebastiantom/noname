#!/usr/bin/env node
/**
 * Deploy-manifest validation (E4: deploy topology). No dependencies, no network, no cluster.
 *
 * Why this exists as a *structural* check and not "grep for the word NetworkPolicy": the properties this
 * workstream promises are relationships between objects — "the browser may not reach Postgres", "api's egress and
 * Postgres's ingress both name each other", "exactly one controller owns a Deployment's replica count". A text
 * search cannot express any of them, and a test that only asserts "a file exists" passes while the policy does
 * nothing (an empty `podSelector` on a policy that carries rules is a namespace-wide allow; a policy without a
 * `podSelector` at all defaults to `{}` — Kubernetes silently applies it to every pod in the namespace).
 *
 * The checker therefore:
 *   1. parses every manifest with a purpose-built YAML subset reader (block maps/sequences, flow maps/sequences,
 *      quoted scalars, literal block scalars). It *throws* on constructs it does not implement (anchors, aliases,
 *      tags, folded scalars, multi-line flow collections) instead of guessing, so a manifest that stops being
 *      readable is a loud failure rather than a silent mis-parse;
 *   2. builds a model of the tree (workloads and their pod labels, NetworkPolicies and their peers);
 *   3. asserts the topology: every workload has a policy, every required edge is granted on *both* sides, every
 *      forbidden edge is denied, no policy is a namespace-wide allow, every HPA/PDB has one owner and sane bounds,
 *      every container has requests/limits, the probes exist, the backup exists (or the ClickHouse decision does),
 *      and every manifest in the tree is actually applied by a kustomization.
 *
 * Usage:
 *   node scripts/check-deploy.mjs                 # validate deploy/, exit 1 on any error
 *   node scripts/check-deploy.mjs --report        # print the derived topology (edges) and exit 0
 *   node scripts/check-deploy.mjs --root=<dir>    # validate another checkout
 *
 * The negative cases (what makes each rule fire) are named and exercised in scripts/check-deploy.test.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// YAML subset parser
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Deliberately small and strict. Every construct it does not support throws with a file:line, because a validator
// that silently misreads a manifest is worse than one that refuses to read it: it would report "ok" on a tree whose
// real shape it never saw.

const UNSUPPORTED_PREFIXES = ["&", "*", "!", "?"];

function stripComment(line) {
  let single = false;
  let double = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !double) single = !single;
    else if (ch === '"' && !single) double = !double;
    else if (ch === "#" && !single && !double && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unescapeDouble(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i += 1;
    const next = text[i];
    if (next === "n") out += "\n";
    else if (next === "t") out += "\t";
    else if (next === "r") out += "\r";
    else if (next === "0") out += "\0";
    else if (next === undefined) out += "\\";
    else out += next;
  }
  return out;
}

function coerceScalar(raw) {
  const text = raw.trim();
  if (text === "") return null;
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return unescapeDouble(text.slice(1, -1));
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "[]") return [];
  if (text === "{}") return {};
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d+\.\d+$/.test(text)) return Number(text);
  return text;
}

/** Recursive-descent reader for a single-line flow collection (`{a: 1, b: [x, y]}`). */
function parseFlow(text, fail) {
  let pos = 0;
  const skipWs = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos += 1;
  };
  const readQuoted = () => {
    const quote = text[pos];
    pos += 1;
    let out = "";
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\\" && quote === '"') {
        out += text[pos + 1] ?? "";
        pos += 2;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && text[pos + 1] === "'") {
          out += "'";
          pos += 2;
          continue;
        }
        pos += 1;
        return out;
      }
      out += ch;
      pos += 1;
    }
    fail("unterminated quoted string in a flow collection");
    return out;
  };
  const readBare = (stops) => {
    const start = pos;
    while (pos < text.length && !stops.includes(text[pos])) pos += 1;
    return text.slice(start, pos);
  };
  const parseValue = () => {
    skipWs();
    const ch = text[pos];
    if (ch === "{") return parseMap();
    if (ch === "[") return parseSeq();
    if (ch === '"' || ch === "'") return readQuoted();
    return coerceScalar(readBare([",", "]", "}"]));
  };
  const parseMap = () => {
    const out = {};
    pos += 1; // {
    skipWs();
    if (text[pos] === "}") {
      pos += 1;
      return out;
    }
    for (;;) {
      skipWs();
      if (pos >= text.length) fail("unterminated flow mapping");
      const key = text[pos] === '"' || text[pos] === "'" ? readQuoted() : readBare([":"]).trim();
      skipWs();
      if (text[pos] !== ":") fail(`expected ':' after flow key ${JSON.stringify(key)}`);
      pos += 1;
      out[key] = parseValue();
      skipWs();
      if (text[pos] === ",") {
        pos += 1;
        continue;
      }
      if (text[pos] === "}") {
        pos += 1;
        return out;
      }
      fail("unterminated flow mapping");
    }
  };
  const parseSeq = () => {
    const out = [];
    pos += 1; // [
    skipWs();
    if (text[pos] === "]") {
      pos += 1;
      return out;
    }
    for (;;) {
      out.push(parseValue());
      skipWs();
      if (text[pos] === ",") {
        pos += 1;
        continue;
      }
      if (text[pos] === "]") {
        pos += 1;
        return out;
      }
      fail("unterminated flow sequence");
    }
  };
  if (text.startsWith("{")) return { value: parseMap(), rest: text.slice(pos) };
  return { value: parseSeq(), rest: text.slice(pos) };
}

class BlockReader {
  constructor(rows, file) {
    this.rows = rows;
    this.file = file;
    this.i = 0;
  }

  fail(message, row) {
    throw new Error(`${this.file}:${row ? row.no : "?"}: ${message}`);
  }

  indentOf(row) {
    const match = row.raw.match(/^ */);
    return match ? match[0].length : 0;
  }

  isSkippable(row) {
    const text = row.raw.trim();
    return text === "" || text.startsWith("#");
  }

  peek() {
    while (this.i < this.rows.length && this.isSkippable(this.rows[this.i])) this.i += 1;
    return this.rows[this.i];
  }

  parseNode(indent) {
    const row = this.peek();
    if (!row) return null;
    if (this.indentOf(row) < indent) return null;
    const text = stripComment(row.raw).trim();
    if (text === "-" || text.startsWith("- ")) return this.parseSequence(this.indentOf(row));
    return this.parseMapping(this.indentOf(row));
  }

  parseMapping(indent) {
    const out = {};
    for (;;) {
      const row = this.peek();
      if (!row) break;
      const rowIndent = this.indentOf(row);
      if (rowIndent < indent) break;
      if (rowIndent > indent) this.fail("unexpected indentation", row);
      const text = stripComment(row.raw).trim();
      if (text === "-" || text.startsWith("- ")) break;
      const match = text.match(/^("[^"]*"|'[^']*'|[^:]+?):(?:\s+(.*))?$/);
      if (!match) this.fail(`expected "key: value", got ${JSON.stringify(text)}`, row);
      const key = match[1].replace(/^["']|["']$/g, "");
      const rest = (match[2] ?? "").trim();
      const keyRow = row;
      this.i += 1;
      if (Object.hasOwn(out, key)) this.fail(`duplicate key ${JSON.stringify(key)}`, keyRow);
      if (rest === "") {
        const next = this.peek();
        out[key] =
          next && this.indentOf(next) > indent ? this.parseNode(this.indentOf(next)) : null;
      } else if (rest.startsWith("|") || rest.startsWith(">")) {
        out[key] = this.parseBlockScalar(rest, indent, keyRow);
      } else {
        out[key] = this.parseInline(rest, keyRow);
      }
    }
    return out;
  }

  parseSequence(indent) {
    const out = [];
    for (;;) {
      const row = this.peek();
      if (!row) break;
      const rowIndent = this.indentOf(row);
      if (rowIndent < indent) break;
      if (rowIndent > indent) this.fail("unexpected indentation in a sequence", row);
      const text = stripComment(row.raw).trim();
      if (!(text === "-" || text.startsWith("- "))) break;
      const after = text === "-" ? "" : text.slice(2).trim();
      if (after === "") {
        this.i += 1;
        const next = this.peek();
        out.push(next && this.indentOf(next) > indent ? this.parseNode(this.indentOf(next)) : null);
        continue;
      }
      if (after.startsWith("|") || after.startsWith(">")) {
        this.i += 1;
        out.push(this.parseBlockScalar(after, indent, row));
        continue;
      }
      const looksLikeKey =
        !after.startsWith("{") &&
        !after.startsWith("[") &&
        /^("[^"]*"|'[^']*'|[^:#][^:]*?):(\s|$)/.test(after);
      if (looksLikeKey) {
        // `- key: value` is a mapping item whose keys are indented two past the dash. Rewriting the row (rather
        // than special-casing the first key) means the nested-block rules below apply unchanged.
        const keyIndent = indent + 2;
        this.rows[this.i] = { raw: `${" ".repeat(keyIndent)}${after}`, no: row.no };
        out.push(this.parseMapping(keyIndent));
        continue;
      }
      this.i += 1;
      out.push(this.parseInline(after, row));
    }
    return out;
  }

  parseBlockScalar(header, parentIndent, row) {
    if (header.startsWith(">")) this.fail("folded scalars (>) are not supported", row);
    const chomp = header.includes("-") ? "strip" : header.includes("+") ? "keep" : "clip";
    const lines = [];
    let contentIndent = null;
    while (this.i < this.rows.length) {
      const current = this.rows[this.i];
      if (current.raw.trim() === "") {
        lines.push("");
        this.i += 1;
        continue;
      }
      const indent = this.indentOf(current);
      if (indent <= parentIndent) break;
      if (contentIndent === null) contentIndent = indent;
      lines.push(current.raw.length >= contentIndent ? current.raw.slice(contentIndent) : "");
      this.i += 1;
    }
    while (chomp !== "keep" && lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const body = lines.join("\n");
    return chomp === "strip" ? body : `${body}\n`;
  }

  parseInline(text, row) {
    if (UNSUPPORTED_PREFIXES.includes(text[0])) {
      this.fail(`${text[0]}: anchors, aliases, tags and complex keys are not supported`, row);
    }
    if (text.startsWith("{") || text.startsWith("[")) {
      const { value, rest } = parseFlow(text, (message) => this.fail(message, row));
      if (rest.trim() !== "")
        this.fail(`trailing content after a flow collection: ${rest.trim()}`, row);
      return value;
    }
    return coerceScalar(text);
  }
}

/** Parse every YAML document in `text`, returning `[{ data, line }]`. Throws on unsupported syntax. */
export function parseDocuments(text, file = "<memory>") {
  const lines = text.split(/\r?\n/);
  const chunks = [];
  let current = { rows: [], line: 1 };
  lines.forEach((raw, index) => {
    if (raw.includes("\t") && /^\s*\t/.test(raw)) {
      throw new Error(`${file}:${index + 1}: tabs are not valid YAML indentation`);
    }
    if (/^---\s*(#.*)?$/.test(raw)) {
      if (current.rows.some((row) => !new BlockReader([row], file).isSkippable(row)))
        chunks.push(current);
      current = { rows: [], line: index + 2 };
      return;
    }
    current.rows.push({ raw, no: index + 1 });
  });
  if (current.rows.some((row) => !new BlockReader([row], file).isSkippable(row)))
    chunks.push(current);

  return chunks.map((chunk) => {
    const reader = new BlockReader(chunk.rows, file);
    const first = reader.peek();
    const data = first ? reader.parseNode(reader.indentOf(first)) : null;
    return { data, line: chunk.line };
  });
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Model
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Cluster-scoped kinds this tree may contain; everything else must carry `metadata.namespace`. */
const CLUSTER_SCOPED = new Set([
  "Namespace",
  "ClusterRole",
  "ClusterRoleBinding",
  "CustomResourceDefinition",
]);

/** Files that exist on purpose outside the kustomization (deliberate acts — see the kustomization comment). */
const UNAPPLIED_BY_DESIGN = new Set([
  "deploy/base/jobs/identity.yaml",
  "deploy/base/jobs/seed.yaml",
]);

const PROPAGATION = ["Ingress", "Egress"];

export const REQUIRED_EDGES = [
  // The public doors. `ingress-controller` is a peer, not a workload: the controller lives outside this namespace.
  ["ingress-controller", "client", 80],
  // "edge → api": the edge is a Cloudflare Worker, so the in-cluster half of that edge is the ingress controller
  // (deploy/base/network/30-api-ingress.yaml explains it).
  ["ingress-controller", "api", 3000],
  // Zitadel's login UI and OAuth redirects are browser traffic; Nango's connect UI and Jaeger's UI are internal
  // tools that an environment may expose deliberately.
  ["ingress-controller", "zitadel", 8080],
  ["ingress-controller", "nango", 3003],
  ["ingress-controller", "jaeger", 16686],

  // api → its dependencies. Both entrypoints (api, worker) run the same dependency set.
  ["api", "postgres", 5432],
  ["api", "dragonfly", 6379],
  ["api", "dragonfly-cache", 6379],
  ["api", "clickhouse", 9000],
  ["api", "clickhouse", 8123],
  ["api", "s3", 9000],
  ["api", "zitadel", 8080],
  ["api", "keto", 4466],
  ["api", "keto", 4467],
  ["api", "vault", 8200],
  ["api", "nango", 3003],
  ["api", "jaeger", 4318],
  ["api", "browser", 3000],
  ["worker", "postgres", 5432],
  ["worker", "dragonfly", 6379],
  ["worker", "clickhouse", 9000],
  ["worker", "s3", 9000],
  ["worker", "browser", 3000],

  // Identity, permissions and integrations reach Postgres for their own databases.
  ["zitadel", "postgres", 5432],
  ["keto", "postgres", 5432],
  ["nango", "postgres", 5432],
  ["nango", "dragonfly", 6379],

  // Jobs → their dependency, and nothing else.
  ["job:migrate", "postgres", 5432],
  ["job:clickhouse-migrate", "clickhouse", 9000],
  ["job:keto-migrate", "postgres", 5432],
  ["job:s3-init", "s3", 9000],
  ["job:retention-check", "postgres", 5432],
  ["job:seed", "api", 3000],
  ["job:seed", "zitadel", 8080],
  ["job:identity", "zitadel", 8080],
  ["job:postgres-backup", "postgres", 5432],
  ["job:postgres-backup", "s3", 9000],
];

/**
 * Edges that must NOT be granted, checked on both the source's egress and the target's ingress.
 * The browser rows are the network-layer form of S1.no_internal_egress: a tenant page must not be able to reach a
 * cluster service even if the app-level SSRF guard is bypassed.
 */
export const FORBIDDEN_EDGES = [
  ["browser", "postgres"],
  ["browser", "api"],
  ["browser", "s3"],
  ["browser", "vault"],
  ["browser", "keto"],
  ["browser", "zitadel"],
  ["browser", "dragonfly"],
  ["browser", "dragonfly-cache"],
  ["browser", "clickhouse"],
  ["client", "api"],
  ["client", "postgres"],
  ["ingress-controller", "postgres"],
  ["ingress-controller", "s3"],
  ["ingress-controller", "vault"],
];

const REQUIRED_HPAS = ["api", "client", "browser"];
const REQUIRED_PDBS = ["api", "browser"];

const DNS_POLICY = "allow-dns-egress";
const DENY_POLICY = "default-deny-all";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function namespacedObjects(doc) {
  if (!isObject(doc) || typeof doc.kind !== "string") return false;
  // `Kustomization` is kustomize's own config, not an applied object; it has no namespace field.
  if (doc.kind === "Kustomization" || doc.kind === "List") return false;
  return true;
}

function podLabels(data) {
  if (data.kind === "CronJob") {
    return isObject(data.spec?.jobTemplate?.spec?.template?.metadata?.labels)
      ? data.spec.jobTemplate.spec.template.metadata.labels
      : {};
  }
  return isObject(data.spec?.template?.metadata?.labels) ? data.spec.template.metadata.labels : {};
}

function templateSpec(data) {
  if (data.kind === "CronJob") return data.spec?.jobTemplate?.spec?.template?.spec ?? {};
  return data.spec?.template?.spec ?? {};
}

function containersOf(data) {
  const spec = templateSpec(data);
  return [...asArray(spec.initContainers), ...asArray(spec.containers)];
}

function portNumbers(container) {
  return asArray(container?.ports)
    .map((port) => (isObject(port) ? Number(port.containerPort) : Number.NaN))
    .filter((port) => Number.isFinite(port));
}

function selectorMatches(selector, labels) {
  if (!isObject(selector)) return false;
  const matchLabels = isObject(selector.matchLabels) ? selector.matchLabels : {};
  for (const [key, value] of Object.entries(matchLabels)) {
    if (String(labels[key]) !== String(value)) return false;
  }
  for (const expression of asArray(selector.matchExpressions)) {
    if (!isObject(expression)) return false;
    const key = expression.key;
    const values = asArray(expression.values).map(String);
    const present = Object.hasOwn(labels, key);
    const actual = String(labels[key]);
    if (expression.operator === "In" && (!present || !values.includes(actual))) return false;
    if (expression.operator === "NotIn" && present && values.includes(actual)) return false;
    if (expression.operator === "Exists" && !present) return false;
    if (expression.operator === "DoesNotExist" && present) return false;
  }
  return true;
}

function selectorIsEmpty(selector) {
  return isObject(selector) && Object.keys(selector).length === 0;
}

function peerMatchesWorkload(peer, workload) {
  if (!isObject(peer)) return false;
  // An ipBlock is not compared against pod identities: a rule that allows a CIDR is checked separately (and the
  // browser's CIDR deliberately excludes every private range, so it cannot match a pod).
  if (!isObject(peer.podSelector)) return false;
  if (!selectorMatches(peer.podSelector, workload.labels)) return false;
  const namespaceSelector = peer.namespaceSelector;
  if (namespaceSelector === undefined || namespaceSelector === null) return true; // same namespace
  if (!selectorMatches(namespaceSelector, { "kubernetes.io/metadata.name": "noname" }))
    return false;
  return selectorMatches(namespaceSelector, workload.namespaceLabels ?? {});
}

function rulePorts(rule) {
  return asArray(rule?.ports)
    .map((port) => (isObject(port) ? Number(port.port) : Number.NaN))
    .filter((port) => Number.isFinite(port));
}

function ruleGrantsPort(rule, port) {
  if (!isObject(rule)) return false;
  if (!Array.isArray(rule.ports) || rule.ports.length === 0) return true; // no ports = every port
  return rulePorts(rule).includes(Number(port));
}

/**
 * Does `rule` admit `target` as a peer, regardless of ports? Used by the forbidden-edge check: "the browser must not
 * reach Postgres on any port" is a property of the peer, not of one port number.
 */
function ruleAdmitsWorkload(rule, direction, target, { ingressController = false } = {}) {
  for (const peer of rulePeers(rule, direction)) {
    if (ingressController) {
      if (peer?.namespaceSelector?.matchLabels?.["kubernetes.io/metadata.name"] === "ingress-nginx")
        return true;
      continue;
    }
    if (peerMatchesWorkload(peer, target)) return true;
  }
  return false;
}

function rulePeers(rule, direction) {
  return asArray(direction === "Ingress" ? rule?.from : rule?.to);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Validation
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * @param {Map<string, string>} files repo-relative POSIX path → file content
 * @returns {{ errors: {rule: string, message: string}[], stats: Record<string, number>, edges: string[] }}
 */
export function validate(files) {
  const errors = [];
  const err = (rule, message) => errors.push({ rule, message });

  const docs = [];
  for (const [file, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!/\.ya?ml$/.test(file)) continue;
    let parsed;
    try {
      parsed = parseDocuments(content, file);
    } catch (error) {
      err("manifest-parse", error instanceof Error ? error.message : String(error));
      continue;
    }
    for (const entry of parsed) {
      if (!namespacedObjects(entry.data)) continue;
      docs.push({
        file,
        line: entry.line,
        scope: file.startsWith("deploy/base/") ? "base" : "overlay",
        kind: entry.data.kind,
        name: entry.data.metadata?.name ?? "<unnamed>",
        namespace: entry.data.metadata?.namespace,
        data: entry.data,
      });
    }
  }

  const base = docs.filter((doc) => doc.scope === "base");
  const byKind = (kind, scope = docs) => scope.filter((doc) => doc.kind === kind);
  const find = (kind, name, scope = base) =>
    scope.find((doc) => doc.kind === kind && doc.name === name);

  // ── namespace hygiene and duplicate objects ────────────────────────────────────────────────────────────────
  for (const doc of base) {
    if (CLUSTER_SCOPED.has(doc.kind)) continue;
    if (doc.namespace !== "noname") {
      err(
        "namespace",
        `${doc.file}: ${doc.kind}/${doc.name} must declare namespace: noname (found ${doc.namespace ?? "none"}).` +
          " Without it the object lands in `default` and the policy silently matches nothing.",
      );
    }
  }
  const seen = new Map();
  for (const doc of base) {
    if (doc.kind === "Namespace") continue;
    const key = `${doc.kind}/${doc.name}`;
    if (seen.has(key)) {
      err("duplicate-object", `${doc.file}: ${key} is also defined in ${seen.get(key)}`);
    } else {
      seen.set(key, doc.file);
    }
  }

  // ── workloads ─────────────────────────────────────────────────────────────────────────────────────────────
  const workloads = [];
  for (const doc of base) {
    if (!["Deployment", "Job", "CronJob"].includes(doc.kind)) continue;
    const labels = { ...podLabels(doc.data) };
    if (doc.kind === "Job") {
      // The Job controller stamps these on every pod it creates (k8s >= 1.27); that is how a policy addresses
      // one-shot work without editing an immutable template.
      labels["batch.kubernetes.io/job-name"] = doc.name;
      labels["job-name"] = doc.name;
    }
    const spec = templateSpec(doc.data);
    workloads.push({
      key: doc.kind === "Deployment" ? (labels.app ?? doc.name) : `job:${doc.name}`,
      kind: doc.kind,
      name: doc.name,
      file: doc.file,
      labels,
      namespaceLabels: { "kubernetes.io/metadata.name": doc.namespace ?? "noname" },
      ports: [...new Set(containersOf(doc.data).flatMap(portNumbers))],
      spec,
      data: doc.data,
    });
  }
  const workloadByKey = new Map(workloads.map((workload) => [workload.key, workload]));

  // ── network policies ──────────────────────────────────────────────────────────────────────────────────────
  const policies = byKind("NetworkPolicy").map((doc) => {
    const spec = doc.data.spec ?? {};
    return {
      ...doc,
      spec,
      podSelector: spec.podSelector,
      policyTypes: asArray(spec.policyTypes).map(String),
      ingress: asArray(spec.ingress),
      egress: asArray(spec.egress),
    };
  });
  const allowPolicies = policies.filter(
    (policy) => policy.ingress.length > 0 || policy.egress.length > 0,
  );
  const baseAllow = allowPolicies.filter((policy) => policy.scope === "base");

  const policyName = (policy) => `${policy.file}: NetworkPolicy/${policy.name}`;

  // The deny-first posture is a hard requirement: without it every allow below is advisory.
  const deny = find("NetworkPolicy", DENY_POLICY, base);
  if (!deny) {
    err("missing-default-deny", `no NetworkPolicy/${DENY_POLICY} in deploy/base/network`);
  } else {
    const spec = deny.data.spec ?? {};
    if (!selectorIsEmpty(spec.podSelector)) {
      err(
        "default-deny-selector",
        `${DENY_POLICY} must select every pod (podSelector: {}) — a narrower selector leaves the rest of the namespace open`,
      );
    }
    if (!PROPAGATION.every((direction) => asArray(spec.policyTypes).includes(direction))) {
      err("default-deny-types", `${DENY_POLICY} must carry policyTypes: [Ingress, Egress]`);
    }
    if (asArray(spec.ingress).length > 0 || asArray(spec.egress).length > 0) {
      err(
        "default-deny-rules",
        `${DENY_POLICY} must carry no rules: with podSelector {} a rule would be a namespace-wide allow`,
      );
    }
  }

  // DNS is the one namespace-wide selector that is legitimate, and only because of what it opens.
  const dns = find("NetworkPolicy", DNS_POLICY, base);
  if (!dns) {
    err(
      "missing-dns-egress",
      `no NetworkPolicy/${DNS_POLICY}: default-deny would break name resolution`,
    );
  } else {
    const spec = dns.data.spec ?? {};
    const rules = asArray(spec.egress);
    const ports = rules.flatMap((rule) => asArray(rule.ports));
    const hasUdp = ports.some((port) => port?.protocol === "UDP" && Number(port.port) === 53);
    const hasTcp = ports.some((port) => port?.protocol === "TCP" && Number(port.port) === 53);
    if (!hasUdp || !hasTcp) {
      err(
        "dns-egress-ports",
        `${DNS_POLICY} must allow both UDP and TCP port 53 (a resolver may be queried over either)`,
      );
    }
    for (const rule of rules) {
      for (const port of asArray(rule.ports)) {
        if (Number(port?.port) !== 53) {
          err("dns-egress-scope", `${DNS_POLICY} opens port ${port?.port}; it may only open 53`);
        }
      }
      for (const peer of asArray(rule.to)) {
        const label = peer?.podSelector?.matchLabels?.["k8s-app"];
        if (label !== "kube-dns") {
          err(
            "dns-egress-scope",
            `${DNS_POLICY} must target the kube-dns pods (k8s-app: kube-dns)`,
          );
        }
      }
    }
  }

  // Per-policy structural rules.
  for (const policy of policies) {
    if (!isObject(policy.spec.podSelector)) {
      // Kubernetes defaults a missing podSelector to {} — the policy then applies to every pod in the namespace.
      // A rule that was written for `app: browser` and lost its selector becomes a namespace-wide allow, which is
      // exactly the failure this rule names.
      err(
        "netpol-podselector",
        `${policyName(policy)}: spec.podSelector is required — a missing selector defaults to {} and applies the policy to every pod in the namespace`,
      );
    }
    if (policy.policyTypes.length === 0) {
      err(
        "netpol-policytypes",
        `${policyName(policy)}: spec.policyTypes must be explicit (k8s infers it, which hides mistakes)`,
      );
    }
    for (const direction of policy.policyTypes) {
      if (!PROPAGATION.includes(direction)) {
        err("netpol-policytypes", `${policyName(policy)}: ${direction} is not Ingress or Egress`);
      }
    }
    const isAllow = policy.ingress.length > 0 || policy.egress.length > 0;
    if (isAllow && selectorIsEmpty(policy.spec.podSelector) && policy.name !== DNS_POLICY) {
      err(
        "no-namespace-wide-allow",
        `${policyName(policy)}: a policy with rules and an empty podSelector is a namespace-wide allow`,
      );
    }
    for (const direction of PROPAGATION) {
      const rules = direction === "Ingress" ? policy.ingress : policy.egress;
      const peersKey = direction === "Ingress" ? "from" : "to";
      if (rules.length > 0 && !policy.policyTypes.includes(direction)) {
        err(
          "netpol-policytypes",
          `${policyName(policy)}: has ${direction.toLowerCase()} rules but does not declare ${direction}`,
        );
      }
      for (const [index, rule] of rules.entries()) {
        const where = `${policyName(policy)} ${direction.toLowerCase()}[${index}]`;
        const peers = rulePeers(rule, direction);
        if (peers.length === 0) {
          err(
            "no-namespace-wide-allow",
            `${where}: no ${peersKey} peers means "everything in this namespace" — name the peer`,
          );
        }
        if (!Array.isArray(rule.ports) || rule.ports.length === 0) {
          err(
            "ports-required",
            `${where}: name the ports — a rule without ports opens every port on that peer`,
          );
        }
        for (const peer of peers) {
          if (!isObject(peer) || Object.keys(peer).length === 0) {
            err(
              "no-namespace-wide-allow",
              `${where}: empty peer ({}) allows every pod in the namespace`,
            );
            continue;
          }
          const unknown = Object.keys(peer).filter(
            (key) => !["podSelector", "namespaceSelector", "ipBlock"].includes(key),
          );
          if (unknown.length > 0) {
            err(
              "netpol-peer-shape",
              `${where}: unknown peer field(s) ${unknown.join(", ")} — they would be dropped and widen the rule`,
            );
          }
          if (peer.namespaceSelector !== undefined && !isObject(peer.podSelector)) {
            err(
              "no-namespace-wide-allow",
              `${where}: namespaceSelector without podSelector allows every pod in that namespace`,
            );
          }
          if (peer.ipBlock !== undefined) {
            const cidr = peer.ipBlock?.cidr;
            if (cidr === "0.0.0.0/0" || cidr === "::/0") {
              const except = asArray(peer.ipBlock.except);
              if (except.length === 0) {
                err(
                  "no-namespace-wide-allow",
                  `${where}: ipBlock ${cidr} without except allows every address`,
                );
              } else {
                for (const required of ["10.0.0.0/8", "169.254.0.0/16"]) {
                  if (!except.includes(required)) {
                    err(
                      "ipblock-except",
                      `${where}: ipBlock ${cidr} must exclude ${required} (cluster/VPC range and the cloud metadata endpoint)`,
                    );
                  }
                }
              }
            }
          }
          if (peer.podSelector !== undefined && peer.ipBlock !== undefined) {
            err(
              "netpol-peer-shape",
              `${where}: a peer cannot combine podSelector and ipBlock (Kubernetes rejects it)`,
            );
          }
        }
      }
    }
  }

  // Every workload must be covered by an allow policy, and no direction may have two owners in base.
  //
  // Coverage means "some allow policy selects this pod set", not "a policy exists per direction": a worker that
  // accepts no connections, or a static nginx that opens no connections, is a correct topology, and demanding a
  // rule in both directions would force an allow nobody needs just to satisfy a checker. Single-owner per
  // direction is what keeps the rules authoritative.
  for (const workload of workloads) {
    const owners = baseAllow.filter(
      (policy) =>
        policy.name !== DNS_POLICY &&
        isObject(policy.spec.podSelector) &&
        selectorMatches(policy.spec.podSelector, workload.labels),
    );
    if (owners.length === 0) {
      err(
        "policy-coverage",
        `${workload.file}: ${workload.kind}/${workload.name} is selected by no NetworkPolicy — default-deny blocks it entirely`,
      );
    }
    for (const direction of PROPAGATION) {
      const directionOwners = owners.filter(
        (policy) => (direction === "Ingress" ? policy.ingress.length : policy.egress.length) > 0,
      );
      if (directionOwners.length > 1) {
        err(
          "policy-single-owner",
          `${workload.kind}/${workload.name} ${direction} is granted by ${directionOwners.map((policy) => policy.name).join(", ")}: one policy per pod set per direction, or the rules become a second source of truth`,
        );
      }
    }
  }
  for (const policy of baseAllow) {
    if (policy.name === DNS_POLICY) continue;
    if (!isObject(policy.spec.podSelector)) continue;
    if (!workloads.some((workload) => selectorMatches(policy.spec.podSelector, workload.labels))) {
      err("policy-orphan", `${policyName(policy)} selects no workload in this tree`);
    }
  }

  // ── edges ────────────────────────────────────────────────────────────────────────────────────────────────
  const targetPolicies = (workload, direction) =>
    baseAllow.filter(
      (policy) =>
        (direction === "Ingress" ? policy.ingress.length : policy.egress.length) > 0 &&
        policy.name !== DNS_POLICY &&
        isObject(policy.spec.podSelector) &&
        selectorMatches(policy.spec.podSelector, workload.labels),
    );

  const ingressGrant = (source, target, port) => {
    for (const policy of targetPolicies(target, "Ingress")) {
      for (const rule of policy.ingress) {
        if (!ruleGrantsPort(rule, port)) continue;
        for (const peer of rulePeers(rule, "Ingress")) {
          if (source.key === "ingress-controller") {
            const namespace = peer?.namespaceSelector?.matchLabels?.["kubernetes.io/metadata.name"];
            if (namespace === "ingress-nginx" && isObject(peer.podSelector)) return true;
            continue;
          }
          if (peerMatchesWorkload(peer, source)) return true;
        }
      }
    }
    return false;
  };

  const egressGrant = (source, target, port) => {
    for (const policy of targetPolicies(source, "Egress")) {
      for (const rule of policy.egress) {
        if (!ruleGrantsPort(rule, port)) continue;
        for (const peer of rulePeers(rule, "Egress")) {
          if (peerMatchesWorkload(peer, target)) return true;
        }
      }
    }
    return false;
  };

  const reportedEdges = [];
  for (const [sourceKey, targetKey, port] of REQUIRED_EDGES) {
    const target = workloadByKey.get(targetKey);
    if (!target) {
      err(
        "edge-target-missing",
        `required edge ${sourceKey} -> ${targetKey}:${port}: no workload "${targetKey}" in the tree`,
      );
      continue;
    }
    if (!target.ports.includes(Number(port))) {
      err(
        "edge-port-missing",
        `required edge ${sourceKey} -> ${targetKey}:${port}: "${targetKey}" does not expose containerPort ${port} (it exposes ${target.ports.join(", ") || "none"})`,
      );
    }
    const source =
      sourceKey === "ingress-controller"
        ? { key: "ingress-controller" }
        : workloadByKey.get(sourceKey);
    if (!source) {
      err(
        "edge-source-missing",
        `required edge ${sourceKey} -> ${targetKey}:${port}: no workload "${sourceKey}"`,
      );
      continue;
    }
    const granted =
      ingressGrant(source, target, port) &&
      (sourceKey === "ingress-controller" ? true : egressGrant(source, target, port));
    if (!granted) {
      const ingressOk = ingressGrant(source, target, port);
      const egressOk =
        sourceKey === "ingress-controller" ? true : egressGrant(source, target, port);
      const missing = [
        ingressOk ? null : `${targetKey}'s ingress`,
        egressOk ? null : `${sourceKey}'s egress`,
      ].filter(Boolean);
      err(
        "edge-missing",
        `required edge ${sourceKey} -> ${targetKey}:${port} is not granted by ${missing.join(" or ")}`,
      );
      continue;
    }
    reportedEdges.push(`${sourceKey} -> ${targetKey}:${port}`);
  }

  for (const [sourceKey, targetKey] of FORBIDDEN_EDGES) {
    const target = workloadByKey.get(targetKey);
    const source =
      sourceKey === "ingress-controller"
        ? { key: "ingress-controller" }
        : workloadByKey.get(sourceKey);
    if (!target || !source) continue;
    const ingressViolations = targetPolicies(target, "Ingress")
      .flatMap((policy) => policy.ingress)
      .filter((rule) =>
        ruleAdmitsWorkload(rule, "Ingress", source, {
          ingressController: sourceKey === "ingress-controller",
        }),
      );
    if (ingressViolations.length > 0) {
      err(
        "edge-forbidden",
        `${targetKey}'s ingress grants ${sourceKey} — this edge must be denied (${sourceKey} must not reach ${targetKey})`,
      );
    }
    if (sourceKey !== "ingress-controller") {
      const egressViolations = targetPolicies(source, "Egress")
        .flatMap((policy) => policy.egress)
        .filter((rule) => ruleAdmitsWorkload(rule, "Egress", target));
      if (egressViolations.length > 0) {
        err(
          "edge-forbidden",
          `${sourceKey}'s egress grants ${targetKey} — this edge must be denied`,
        );
      }
    }
  }

  // ── autoscaling ───────────────────────────────────────────────────────────────────────────────────────────
  const hpas = byKind("HorizontalPodAutoscaler");
  for (const name of REQUIRED_HPAS) {
    const hpa = find("HorizontalPodAutoscaler", name);
    if (!hpa) {
      err("missing-hpa", `no HorizontalPodAutoscaler/${name} — ${name} cannot scale with load`);
      continue;
    }
    const spec = hpa.data.spec ?? {};
    const target = workloadByKey.get(name);
    if (spec.scaleTargetRef?.kind !== "Deployment" || spec.scaleTargetRef?.name !== name) {
      err(
        "hpa-target",
        `HorizontalPodAutoscaler/${name}: scaleTargetRef must be Deployment/${name}`,
      );
    } else if (!target) {
      err(
        "hpa-target",
        `HorizontalPodAutoscaler/${name}: scaleTargetRef Deployment/${name} does not exist`,
      );
    }
    const min = spec.minReplicas;
    const max = spec.maxReplicas;
    if (!Number.isInteger(min) || min < 1)
      err("hpa-bounds", `HorizontalPodAutoscaler/${name}: minReplicas must be an integer >= 1`);
    if (!Number.isInteger(max) || max <= min) {
      err(
        "hpa-bounds",
        `HorizontalPodAutoscaler/${name}: maxReplicas (${max}) must be greater than minReplicas (${min})`,
      );
    }
    const cpuMetric = asArray(spec.metrics).find(
      (metric) => metric?.type === "Resource" && metric?.resource?.name === "cpu",
    );
    if (!cpuMetric) {
      err("hpa-metric", `HorizontalPodAutoscaler/${name}: needs a Resource/cpu metric`);
    } else {
      const targetSpec = cpuMetric.resource.target ?? {};
      const utilization = Number(targetSpec.averageUtilization);
      if (
        targetSpec.type !== "Utilization" ||
        !Number.isFinite(utilization) ||
        utilization < 1 ||
        utilization > 100
      ) {
        err(
          "hpa-metric",
          `HorizontalPodAutoscaler/${name}: cpu target must be type Utilization with 1..100 (found ${JSON.stringify(targetSpec)})`,
        );
      }
    }
    if (
      !isObject(spec.behavior?.scaleDown) ||
      Number(spec.behavior.scaleDown.stabilizationWindowSeconds) < 60
    ) {
      err(
        "hpa-behavior",
        `HorizontalPodAutoscaler/${name}: needs a scaleDown stabilization window >= 60s or replicas flap`,
      );
    }
    // Two owners for one field is a drift generator: the HPA writes spec.replicas, `kubectl apply` writes it back.
    if (target && target.data.spec?.replicas !== undefined) {
      err(
        "hpa-replicas-owned",
        `${target.file}: ${target.kind}/${target.name} declares spec.replicas while HorizontalPodAutoscaler/${name} owns it`,
      );
    }
  }
  for (const hpa of hpas) {
    if (!REQUIRED_HPAS.includes(hpa.name)) {
      err(
        "hpa-unexpected",
        `${hpa.file}: HorizontalPodAutoscaler/${hpa.name} is not one of the documented scalables`,
      );
    }
  }

  // ── disruption budgets ────────────────────────────────────────────────────────────────────────────────────
  for (const name of REQUIRED_PDBS) {
    const pdb = find("PodDisruptionBudget", name);
    if (!pdb) {
      err(
        "missing-pdb",
        `no PodDisruptionBudget/${name} — a node drain can take every replica at once`,
      );
      continue;
    }
    const spec = pdb.data.spec ?? {};
    const workload = workloadByKey.get(name);
    if (!workload || !selectorMatches(spec.selector, workload.labels)) {
      err(
        "pdb-selector",
        `PodDisruptionBudget/${name}: selector does not match Deployment/${name}'s pod labels`,
      );
    }
    if (selectorIsEmpty(spec.selector)) {
      err(
        "pdb-selector",
        `PodDisruptionBudget/${name}: an empty selector would cover every pod in the namespace`,
      );
    }
    const hasMin = spec.minAvailable !== undefined;
    const hasMax = spec.maxUnavailable !== undefined;
    if (hasMin === hasMax) {
      err(
        "pdb-shape",
        `PodDisruptionBudget/${name}: set exactly one of minAvailable or maxUnavailable`,
      );
    }
    if (hasMax) {
      const max = Number(spec.maxUnavailable);
      if (!Number.isFinite(max) || max < 1) {
        err(
          "pdb-shape",
          `PodDisruptionBudget/${name}: maxUnavailable ${spec.maxUnavailable} blocks every voluntary disruption`,
        );
      }
    }
    if (hasMin) {
      const hpa = find("HorizontalPodAutoscaler", name);
      const min = Number(spec.minAvailable);
      const floor = Number(hpa?.data?.spec?.minReplicas ?? workload?.data?.spec?.replicas ?? 1);
      if (Number.isFinite(min) && min >= floor) {
        err(
          "pdb-shape",
          `PodDisruptionBudget/${name}: minAvailable ${min} >= the replica floor ${floor} leaves zero allowed disruptions, so a drain hangs`,
        );
      }
    }
  }

  // ── resources ────────────────────────────────────────────────────────────────────────────────────────────
  for (const workload of workloads) {
    for (const container of containersOf(workload.data)) {
      const name = container?.name ?? "<unnamed>";
      const requests = container?.resources?.requests ?? {};
      const limits = container?.resources?.limits ?? {};
      const missing = [];
      if (requests.cpu === undefined) missing.push("requests.cpu");
      if (requests.memory === undefined) missing.push("requests.memory");
      if (limits.memory === undefined) missing.push("limits.memory");
      if (missing.length > 0) {
        err(
          "resources",
          `${workload.file}: ${workload.kind}/${workload.name} container ${name} is missing ${missing.join(", ")}` +
            (requests.cpu === undefined && workload.key === "api"
              ? " (an HPA cannot compute utilization without requests.cpu)"
              : ""),
        );
      }
    }
  }

  // ── probes ───────────────────────────────────────────────────────────────────────────────────────────────
  const probePath = (container, probe) => container?.[probe]?.httpGet?.path;
  const deployment = (name) => find("Deployment", name);
  const apiDeployment = deployment("api");
  if (apiDeployment) {
    const container = asArray(apiDeployment.data.spec?.template?.spec?.containers).find(
      (entry) => entry.name === "api",
    );
    if (probePath(container, "readinessProbe") !== "/ready") {
      err(
        "probe-api",
        "Deployment/api: readinessProbe must GET /ready (readiness is 'can serve traffic', not 'process alive')",
      );
    }
    if (probePath(container, "livenessProbe") !== "/health") {
      err("probe-api", "Deployment/api: livenessProbe must GET /health");
    }
  }
  const clientDeployment = deployment("client");
  if (clientDeployment) {
    const container = asArray(clientDeployment.data.spec?.template?.spec?.containers).find(
      (entry) => entry.name === "client",
    );
    if (probePath(container, "readinessProbe") !== "/") {
      err(
        "probe-client",
        "Deployment/client: readinessProbe must GET / (the server's own contract)",
      );
    }
    if (probePath(container, "livenessProbe") !== "/") {
      err(
        "probe-client",
        "Deployment/client: livenessProbe must GET / — without it a broken nginx is never restarted",
      );
    }
  }
  const browserDeployment = deployment("browser");
  if (browserDeployment) {
    const container = asArray(browserDeployment.data.spec?.template?.spec?.containers).find(
      (entry) => entry.name === "chromium",
    );
    for (const probe of ["startupProbe", "readinessProbe", "livenessProbe"]) {
      const value = container?.[probe];
      const hasTarget =
        isObject(value?.tcpSocket) || isObject(value?.httpGet) || isObject(value?.exec);
      if (!hasTarget) {
        err(
          "probe-browser",
          `Deployment/browser: ${probe} is missing (a slow Chromium boot must not be read as a crash)`,
        );
      }
    }
  }

  // ── durable object storage ───────────────────────────────────────────────────────────────────────────────
  // s3rver keeps its objects in the image's hard-coded `/tmp/s3rver` (read from the running pod's server.js).
  // Without a PVC there, the writable layer is the store: every pod restart deletes every recorded replay chunk
  // while ClickHouse keeps the session rows — the split brain in
  // docs/2026-12-05/SESSION-REPLAY-PLAYBACK-FINDINGS.md (P0.1 R1). This rule fails if that mount disappears again.
  const s3Deployment = deployment("s3");
  if (!s3Deployment) {
    err("s3-persistence", "no Deployment/s3 — asset and replay storage has no workload");
  } else {
    const spec = s3Deployment.data.spec?.template?.spec ?? {};
    const container = asArray(spec.containers).find((entry) => entry.name === "s3");
    const mount = asArray(container?.volumeMounts).find(
      (entry) => entry.mountPath === "/tmp/s3rver",
    );
    const volume = mount
      ? asArray(spec.volumes).find((entry) => entry.name === mount.name)
      : undefined;
    if (!mount) {
      err(
        "s3-persistence",
        "Deployment/s3 does not mount the image's data directory (/tmp/s3rver): every restart deletes recorded replays",
      );
    } else if (!isObject(volume?.persistentVolumeClaim)) {
      err(
        "s3-persistence",
        `Deployment/s3 mounts ${mount.name} at /tmp/s3rver but the volume is not a PVC`,
      );
    } else if (!find("PersistentVolumeClaim", volume.persistentVolumeClaim.claimName)) {
      err(
        "s3-persistence",
        `Deployment/s3 references PVC ${volume.persistentVolumeClaim.claimName}, which is not defined`,
      );
    }
    if (s3Deployment.data.spec?.strategy?.type !== "Recreate") {
      err(
        "s3-persistence",
        "Deployment/s3 must use strategy Recreate: two s3rver processes on one ReadWriteOnce directory corrupt it",
      );
    }
  }

  // ── backups ──────────────────────────────────────────────────────────────────────────────────────────────
  const backup = find("CronJob", "postgres-backup");
  if (!backup) {
    err("missing-backup", "no CronJob/postgres-backup — the source of truth has no dump");
  } else {
    const spec = backup.data.spec ?? {};
    if (typeof spec.schedule !== "string" || spec.schedule.trim().split(/\s+/).length !== 5) {
      err(
        "backup-schedule",
        `CronJob/postgres-backup: schedule ${JSON.stringify(spec.schedule)} is not a 5-field cron expression`,
      );
    }
    if (spec.concurrencyPolicy !== "Forbid") {
      err(
        "backup-concurrency",
        "CronJob/postgres-backup: concurrencyPolicy must be Forbid (two dumps race the retention prune)",
      );
    }
    const containers = containersOf(backup.data);
    const script = containers
      .map((container) => [...asArray(container.command), ...asArray(container.args)].join("\n"))
      .join("\n");
    if (!script.includes("pg_dump")) {
      err("backup-method", "CronJob/postgres-backup: the dump command does not invoke pg_dump");
    }
    if (!script.includes("pg_dumpall")) {
      err(
        "backup-method",
        "CronJob/postgres-backup: roles are not dumped (pg_dumpall --globals-only), so a restore loses ownership",
      );
    }
    const env = containers.flatMap((container) => asArray(container.env));
    const envValue = (name) => env.find((entry) => entry?.name === name)?.value;
    const retention = Number(envValue("RETENTION_DAYS"));
    if (!Number.isFinite(retention) || retention < 7) {
      err(
        "backup-retention",
        `CronJob/postgres-backup: RETENTION_DAYS must be a number >= 7 (found ${JSON.stringify(envValue("RETENTION_DAYS"))})`,
      );
    }
    if (envValue("BACKUP_BUCKET") === undefined) {
      err(
        "backup-target",
        "CronJob/postgres-backup: BACKUP_BUCKET is not set, so the destination is implicit",
      );
    }
    if (!script.includes("s3 ") && !script.includes("s3://")) {
      err(
        "backup-target",
        "CronJob/postgres-backup: the upload step does not reference an s3 destination",
      );
    }
    if (!script.includes("RETENTION_DAYS")) {
      err(
        "backup-retention",
        "CronJob/postgres-backup: the prune step does not use RETENTION_DAYS",
      );
    }
    const restore = files.get("deploy/base/backup/RESTORE.md");
    if (!restore) {
      err(
        "missing-restore-note",
        "deploy/base/backup/RESTORE.md is missing — an undocumented dump is not a recovery plan",
      );
    } else {
      for (const required of ["pg_restore", "globals.sql"]) {
        if (!restore.includes(required)) {
          err("restore-note", `deploy/base/backup/RESTORE.md does not mention ${required}`);
        }
      }
    }
  }
  const clickhouseBackup = docs.find(
    (doc) => doc.kind === "CronJob" && /clickhouse/i.test(doc.name) && /backup/i.test(doc.name),
  );
  if (!clickhouseBackup) {
    const decision = files.get("deploy/base/backup/DECISION-CLICKHOUSE.md");
    if (!decision) {
      err(
        "clickhouse-backup-undecided",
        "ClickHouse has no backup CronJob and deploy/base/backup/DECISION-CLICKHOUSE.md does not record why — state the decision or implement the backup",
      );
    } else {
      for (const required of [
        "decision: no-scheduled-clickhouse-backup",
        "status: accepted",
        "review-trigger:",
      ]) {
        if (!decision.includes(required)) {
          err(
            "clickhouse-decision",
            `DECISION-CLICKHOUSE.md is missing the ${JSON.stringify(required)} marker`,
          );
        }
      }
    }
  }

  // ── kustomization coverage ───────────────────────────────────────────────────────────────────────────────
  const kustomizationPath = "deploy/base/kustomization.yaml";
  const kustomization = files.get(kustomizationPath);
  if (!kustomization) {
    err("missing-kustomization", `${kustomizationPath} not found`);
  } else {
    const parsed = parseDocuments(kustomization, kustomizationPath)[0]?.data ?? {};
    const resources = asArray(parsed.resources).map(String);
    for (const resource of resources) {
      const resolved = path.posix.join("deploy/base", resource);
      if (!files.has(resolved)) {
        err(
          "kustomization-resource",
          `${kustomizationPath} lists ${resource}, which does not exist`,
        );
      }
    }
    const listed = new Set(resources.map((resource) => path.posix.join("deploy/base", resource)));
    for (const file of files.keys()) {
      if (!file.startsWith("deploy/base/")) continue;
      if (!/\.ya?ml$/.test(file)) continue;
      if (file === kustomizationPath) continue;
      if (UNAPPLIED_BY_DESIGN.has(file)) continue;
      if (!listed.has(file)) {
        err(
          "kustomization-coverage",
          `${file} is not referenced by deploy/base/kustomization.yaml — a manifest nothing applies is a claim, not a control`,
        );
      }
    }
  }
  for (const [file, content] of files) {
    if (!/^deploy\/overlays\/[^/]+\/kustomization\.ya?ml$/.test(file)) continue;
    const parsed = parseDocuments(content, file)[0]?.data ?? {};
    for (const resource of asArray(parsed.resources).map(String)) {
      if (resource.startsWith("../../")) continue;
      const resolved = path.posix.join(path.posix.dirname(file), resource);
      if (!files.has(resolved)) {
        err("kustomization-resource", `${file} lists ${resource}, which does not exist`);
      }
    }
  }

  const stats = {
    manifests: [...files.keys()].filter((file) => /\.ya?ml$/.test(file)).length,
    networkPolicies: policies.length,
    hpAs: hpas.length,
    pdbs: byKind("PodDisruptionBudget").length,
    cronJobs: byKind("CronJob").length,
    containers: workloads.reduce(
      (total, workload) => total + containersOf(workload.data).length,
      0,
    ),
    requiredEdges: REQUIRED_EDGES.length,
    forbiddenEdges: FORBIDDEN_EDGES.length,
    errors: errors.length,
  };
  return { errors, stats, edges: reportedEdges };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Read every YAML and backup Markdown file under `root/deploy`. */
export function loadTree(root = process.cwd()) {
  const files = new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ya?ml|md)$/.test(entry.name) && full.includes(`${path.sep}deploy${path.sep}`)) {
        files.set(
          path.relative(root, full).split(path.sep).join("/"),
          fs.readFileSync(full, "utf8"),
        );
      }
    }
  };
  walk(path.join(root, "deploy"));
  return files;
}

function main() {
  const rootArg = process.argv.find((argument) => argument.startsWith("--root="));
  const root = rootArg ? rootArg.slice("--root=".length) : process.cwd();
  const files = loadTree(root);
  if (files.size === 0) {
    console.error(`no manifests found under ${path.join(root, "deploy")}`);
    process.exit(1);
  }
  const { errors, stats, edges } = validate(files);
  if (process.argv.includes("--report")) {
    for (const edge of edges) console.log(edge);
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  for (const error of errors) console.error(`${error.rule}: ${error.message}`);
  if (errors.length > 0) {
    console.error(`\ndeploy: ${errors.length} violation(s) across ${stats.manifests} manifests`);
    process.exit(1);
  }
  console.log(
    `deploy ok — ${stats.networkPolicies} NetworkPolicies (${stats.requiredEdges} required edges, ` +
      `${stats.forbiddenEdges} forbidden), ${stats.hpAs} HPAs, ${stats.pdbs} PDBs, ${stats.cronJobs} CronJobs, ` +
      `${stats.containers} containers with requests/limits, ${stats.manifests} manifests`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
