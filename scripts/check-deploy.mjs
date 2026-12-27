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
 *      the warm pool has one autoscaler per rendered environment (a KEDA ScaledObject whose warm floor, queue
 *      trigger, PDB and only network peer are stated), and every manifest in the tree is actually applied by a
 *      kustomization.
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
import { fileURLToPath, pathToFileURL } from "node:url";

/** The checkout this script belongs to — the env contract it reads lives beside it, not under `--root`. */
const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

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

/**
 * Private and link-local ranges every internet egress rule must exclude. Kept as one list because three workloads
 * (api/worker, browser, Nango) and two Jobs write the same rule; the validator compares each against this list so the
 * exclusions cannot drift or shrink without a failing gate. `10/8` covers the pod CIDR (10.42/16) and the service
 * CIDR (10.43/16) as well as VPC ranges; `169.254/16` is the cloud metadata endpoint.
 */
export const REQUIRED_EXCEPT = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "100.64.0.0/10",
];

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
  // The eval job inside the worker is an API client (`EVAL_API_BASE`): it reads the tenant's routes and spec
  // through the public API, not the database. Without this hop, tier 2 fails on connection refused the moment the
  // consumer is wired (`deploy/base/app/api.yaml`). Both sides are in `30-api-ingress.yaml` / `31-api-egress.yaml`.
  ["worker", "api", 3000],
  // The worker runs the same image with RUN_WORKERS=true, so it has the *same* dependency set — enumerated edge by edge
  // rather than assumed, because a policy grants by pod set: if this list stops at five edges, the other seven are
  // still granted (`app in (api, worker)`) and nothing checks them. Granted must equal asserted.
  ["worker", "postgres", 5432],
  ["worker", "dragonfly", 6379],
  ["worker", "dragonfly-cache", 6379],
  ["worker", "clickhouse", 9000],
  ["worker", "clickhouse", 8123],
  ["worker", "s3", 9000],
  ["worker", "zitadel", 8080],
  ["worker", "keto", 4466],
  ["worker", "keto", 4467],
  ["worker", "vault", 8200],
  ["worker", "nango", 3003],
  ["worker", "jaeger", 4318],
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

  // The open internet. Not a pod target: it is the ipBlock rule (with REQUIRED_EXCEPT) that lets these workloads do
  // their job at all — the API calls R2/email/webhooks/AI providers, the browser renders tenant pages, and the two
  // backup Jobs write to whatever object store the environment names (in-cluster s3rver locally, R2 in production).
  // Treating "internet" as a first-class edge means removing one of these rules is a failing gate, not a silent
  // outage discovered when the first email fails to send.
  ["api", "internet", 443],
  ["api", "internet", 80],
  ["worker", "internet", 443],
  ["worker", "internet", 80],
  ["browser", "internet", 443],
  ["browser", "internet", 80],
  ["nango", "internet", 443],
  ["job:postgres-backup", "internet", 443],
  ["job:s3-mirror", "internet", 443],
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
const REQUIRED_PDBS = ["api", "browser", "client"];

/**
 * The warm pool (E3/V4): the browser (Chromium/CDP) fleet, whose production scaler is a KEDA ScaledObject over the
 * eval queue. The constants below are the facts the rules check against — not a second copy of the manifest: the
 * queue name is read from the source of truth (`bullmq-queues.ts`) the way the Postgres pool size is read from
 * `drizzle.ts`, so renaming the eval queue fails the gate instead of silently detaching the scaler.
 */
const WARM_POOL_TARGET = "browser";
const KEDA_NAMESPACE = "keda";
const KEDA_OPERATOR_NAMESPACE_LABEL = "kubernetes.io/metadata.name";
/**
 * Pod identities that execute the scaler and therefore need the queue port. At KEDA 2.17 the operator runs the
 * scalers and the metrics adapter is a thin gRPC shim (`keda-operator` ↔ `keda-operator-metrics-apiserver` on
 * :9666, chart values `operator.metricsServiceTargetPort`), so the operator label is the one the chart produces.
 * The adapter identity is accepted too, because the split has moved between versions and the security property is
 * "only the queue port, only these identities" — not the name of the container that happens to hold the connection.
 * A second, explicit adapter peer with the same queue-port-only shape is legitimate.
 */
const KEDA_SCALER_IDENTITIES = [
  { "app.kubernetes.io/name": "keda-operator" },
  { "app.kubernetes.io/name": "keda-operator-metrics-apiserver" },
];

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

// ── ipBlock arithmetic ────────────────────────────────────────────────────────────────────────────────────────
// An ipBlock is the one peer kind that can silently re-open an edge the podSelector rules closed: a rule
// `ipBlock: {cidr: 10.43.0.0/16}` on the browser reaches the service network without naming a single Service, and a
// podSelector-only forbidden-edge check cannot see it. These helpers answer the only question that matters: does
// this ipBlock admit an address inside the cluster, the VPC or the metadata endpoint?

function ipv4ToInt(address) {
  const parts = String(address).split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function cidrRange(cidr) {
  if (typeof cidr !== "string" || !cidr.includes("/")) return null;
  const [base, bitsRaw] = cidr.split("/");
  const bits = Number(bitsRaw);
  const start = ipv4ToInt(base);
  if (start === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return null;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const network = (start & mask) >>> 0;
  const end = bits === 0 ? 0xffffffff : (network + 2 ** (32 - bits) - 1) >>> 0;
  return [network, end];
}

/** Ranges that must never be reachable by an "internet" rule; the validator's REQUIRED_EXCEPT, as numbers. */
const PRIVATE_RANGES = REQUIRED_EXCEPT.map(cidrRange).filter(Boolean);

/** Is every address in [start, end] covered by one of the except ranges? */
function intervalCovered(start, end, exceptRanges) {
  let cursor = start;
  while (cursor <= end) {
    const covering = exceptRanges.find(([from, to]) => from <= cursor && cursor <= to);
    if (!covering) return false;
    cursor = covering[1] + 1;
  }
  return true;
}

/** Does this ipBlock admit any address inside the cluster/VPC/metadata ranges? */
function ipBlockAdmitsPrivate(peer) {
  const range = cidrRange(peer?.ipBlock?.cidr);
  if (!range) return false;
  const exceptRanges = asArray(peer.ipBlock.except).map(cidrRange).filter(Boolean);
  for (const [privateStart, privateEnd] of PRIVATE_RANGES) {
    const overlapStart = Math.max(range[0], privateStart);
    const overlapEnd = Math.min(range[1], privateEnd);
    if (overlapStart > overlapEnd) continue;
    if (!intervalCovered(overlapStart, overlapEnd, exceptRanges)) return true;
  }
  return false;
}

/**
 * Fenced code blocks, paired line by line.
 *
 * Round 3 introduced this after discovering that a rule reading commands has to know where commands are: the first
 * version of the restore rules matched prose as well, and RESTORE.md deliberately quotes the broken `psql -c` form in
 * its explanation. A character-level /```([\s\S]*?)```/ scan would have been wrong for the same reason — a document
 * that quotes an inline span like "``:'pw'``" would pair the two-backtick run as a fence and offset every later block.
 * CommonMark's rule is exact: a fenced block opens and closes on a line that is nothing but three or more backticks,
 * with an optional info string on the *opening* line only (hence the `[A-Za-z0-9_-]*` class, which accepts `bash` and
 * `yaml` but not a closing line that carries trailing prose).
 *
 * Scope: this returns the fences of the one document it is given. Rule 2 below (`restore-password-stdin`) therefore
 * reasons about RESTORE.md's own commands, not about every shell snippet in the repository — a command block in
 * another document cannot satisfy it, which is what keeps the rule about *this* runbook.
 */
function fencedBlocks(text) {
  const blocks = [];
  let open = null;
  for (const line of String(text).split(/\r?\n/)) {
    const fence = line.match(/^\s{0,3}(`{3,})[A-Za-z0-9_-]*\s*$/);
    if (fence) {
      if (open === null) open = [];
      else {
        blocks.push(open.join("\n"));
        open = null;
      }
      continue;
    }
    if (open !== null) open.push(line);
  }
  return blocks;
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

/**
 * Is this peer a workload that executes the scaler — the KEDA operator (2.17) or, explicitly, its metrics adapter?
 *
 * The scaler principal is outside this namespace and is not a workload in this tree, so it cannot be matched by
 * `peerMatchesWorkload`, which deliberately resolves pod labels inside `noname` only. A namespace selector without
 * a pod selector is *not* a match here: that would be a namespace-wide allow, the exact shape the policy tree
 * exists to prevent.
 */
function isKedaQueueClientPeer(peer) {
  if (!isObject(peer) || !isObject(peer.podSelector)) return false;
  return (
    peerNamesKedaNamespace(peer) &&
    KEDA_SCALER_IDENTITIES.some((labels) => selectorMatches(peer.podSelector, labels))
  );
}

/**
 * Does this peer's `namespaceSelector` *name* the KEDA namespace?
 *
 * Resolved through `selectorMatches` rather than a `matchLabels` lookup, because the `matchExpressions` form
 * (`{key: kubernetes.io/metadata.name, operator: In, values: [keda]}`) grants exactly the same traffic and a
 * validator that read only `matchLabels` would let it through. An absent selector means "same namespace" (keda is
 * not that), and an empty `{}` means *every* namespace — rejected by the generic no-namespace-wide-allow rule, not
 * answered here as if it were a deliberate keda door.
 */
function peerNamesKedaNamespace(peer) {
  const selector = peer?.namespaceSelector;
  if (!isObject(selector) || Object.keys(selector).length === 0) return false;
  return selectorMatches(selector, { [KEDA_OPERATOR_NAMESPACE_LABEL]: KEDA_NAMESPACE });
}

/**
 * Canonical, order-independent form of an HPA behaviour policy list (`type:value:periodSeconds`). Used by
 * `scaledobject-parity`: the mirrored scale-up/scale-down policies are part of "the same policy on a different
 * metric", and a bare window comparison would miss a policy that drifted.
 */
function policySignature(behavior) {
  return asArray(behavior?.policies)
    .map((policy) => `${policy?.type}:${policy?.value}:${policy?.periodSeconds}`)
    .sort()
    .join(",");
}

/**
 * Parse `host[:port]` out of an environment endpoint value: a bare `host:port`, or any `scheme://host:port/…` URL.
 * Used by the pool-consumer rule, which must accept both the short Service name (`browser`) and the FQDN form the
 * ScaledObject itself uses for the queue (`browser.noname.svc.cluster.local`) — a rule that only matched one spelling
 * would reject a correct manifest.
 */
function parseEndpoint(value) {
  const match = String(value ?? "").match(
    /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/?#:\s]+)(?::(\d{1,5}))?(?:[/?#]|$)/i,
  );
  if (!match) return null;
  return {
    host: match[1].toLowerCase().replace(/\.$/, ""),
    port: match[2] === undefined ? null : Number(match[2]),
  };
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

  // ── file hygiene ───────────────────────────────────────────────────────────────────────────────────────────
  // A UTF-8 BOM is invisible in every diff and editor, and it breaks the two things that read these files outside a
  // browser: `node --check` rejects a BOM before `#!` ("Invalid or unexpected token"), and a YAML comment stops being
  // a comment because `#` is no longer the first character — the line quietly becomes a mapping key with a long name.
  // Both happened in this lane, which is why it is a rule and not a convention.
  for (const [file, content] of files) {
    if (content.startsWith("\uFEFF")) {
      err(
        "utf8-bom",
        `${file} starts with a UTF-8 BOM — strip it (node --check rejects a BOM before #!, and a YAML comment after a BOM is parsed as a mapping key)`,
      );
    }
  }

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
                // The exclusion list is the security property of the internet rules (the API is an
                // intentional egress point; the except list is what keeps it from becoming a path back inside).
                // Every range is required, so a rule cannot be "helpfully" shortened to 10/8 and 169.254/16.
                for (const required of REQUIRED_EXCEPT) {
                  if (!except.includes(required)) {
                    err(
                      "ipblock-except",
                      `${where}: ipBlock ${cidr} must exclude ${required} — the full private/link-local list (${REQUIRED_EXCEPT.join(", ")}) is what keeps an internet rule from reaching the cluster or the metadata endpoint`,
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

  /**
   * Is there an egress rule from `source` to the open internet on `port`, with every private range excluded?
   * "Internet" is a destination no podSelector can name, so this is the one edge kind checked at the ipBlock level.
   */
  const internetGrant = (source, port) => {
    for (const policy of targetPolicies(source, "Egress")) {
      for (const rule of policy.egress) {
        if (!ruleGrantsPort(rule, port)) continue;
        for (const peer of rulePeers(rule, "Egress")) {
          const cidr = peer?.ipBlock?.cidr;
          if (cidr !== "0.0.0.0/0") continue;
          const except = asArray(peer.ipBlock.except).map(String);
          if (REQUIRED_EXCEPT.every((range) => except.includes(range))) return true;
        }
      }
    }
    return false;
  };

  const reportedEdges = [];
  for (const [sourceKey, targetKey, port] of REQUIRED_EDGES) {
    if (targetKey === "internet") {
      const source = workloadByKey.get(sourceKey);
      if (!source) {
        err(
          "edge-source-missing",
          `required edge ${sourceKey} -> internet:${port}: no workload "${sourceKey}" — has it been renamed?`,
        );
        continue;
      }
      if (!internetGrant(source, port)) {
        err(
          "edge-missing",
          `required edge ${sourceKey} -> internet:${port} is not granted: ${sourceKey} needs an egress ipBlock 0.0.0.0/0 except ${REQUIRED_EXCEPT.join(", ")} on port ${port}`,
        );
        continue;
      }
      reportedEdges.push(`${sourceKey} -> internet:${port}`);
      continue;
    }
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
      // An ipBlock that admits a private address is an allow to *every* cluster workload: it re-opens this forbidden
      // edge without naming a single Service, which is exactly what a podSelector-only check cannot see.
      const privateBlocks = targetPolicies(source, "Egress")
        .flatMap((policy) => policy.egress)
        .flatMap((rule) => rulePeers(rule, "Egress"))
        .filter((peer) => isObject(peer?.ipBlock) && ipBlockAdmitsPrivate(peer));
      if (privateBlocks.length > 0) {
        err(
          "edge-forbidden",
          `${sourceKey}'s egress has an ipBlock that admits private/cluster addresses (${privateBlocks
            .map((peer) => peer.ipBlock.cidr)
            .join(", ")}) — that grants every cluster workload, including ${targetKey}`,
        );
      }
    }
    const ingressPrivateBlocks = targetPolicies(target, "Ingress")
      .flatMap((policy) => policy.ingress)
      .flatMap((rule) => rulePeers(rule, "Ingress"))
      .filter((peer) => isObject(peer?.ipBlock) && ipBlockAdmitsPrivate(peer));
    if (ingressPrivateBlocks.length > 0) {
      err(
        "edge-forbidden",
        `${targetKey}'s ingress has an ipBlock that admits private/cluster addresses (${ingressPrivateBlocks
          .map((peer) => peer.ipBlock.cidr)
          .join(", ")}) — any pod, including ${sourceKey}, could reach it`,
      );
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

  // ── the queue drainer's role ────────────────────────────────────────────────────────────────────────────────
  // `Deployment/worker` is the only Deployment that sets RUN_WORKERS="true", i.e. the only process that starts the
  // BullMQ workers (`platform/worker-runtime.ts`) and therefore the only one that can create an eval job. The warm
  // pool's consumer rule depends on that fact, so it is asserted here rather than inferred from the manifest's name:
  // a worker that silently ran as an api (the default is off) would leave every queue undrained.
  const workerDoc = find("Deployment", "worker");
  if (!workerDoc) {
    err(
      "worker-role",
      "no Deployment/worker — the queue drainer and the warm pool's only consumer is missing",
    );
  } else {
    const drainsQueues = containersOf(workerDoc.data).some((container) =>
      asArray(container?.env).some(
        (entry) => entry?.name === "RUN_WORKERS" && String(entry?.value) === "true",
      ),
    );
    if (!drainsQueues) {
      err(
        "worker-role",
        `Deployment/worker must set RUN_WORKERS="true" on a container — it is the only Deployment that drains queues (and therefore the only process that can create an eval job); the api sets "false", and a worker left at the default is an api that never drains anything`,
      );
    }
  }

  // ── the warm pool (E3 / progressive delivery V4) ──────────────────────────────────────────────────────────
  // The browser (Chromium/CDP) fleet is the platform's warm pool: a cold Chromium start is ~30 s (browser boot +
  // first page), so the eval gate for a newly pointed bundle must find a warm endpoint. Production scales it on the
  // eval queue with a KEDA ScaledObject (deploy/overlays/prod/warm-pool.yaml); base carries the CPU HPA as the
  // no-KEDA fallback, and every rendered environment must have exactly one of the two. The rules below are about
  // the relationships — warm floor, queue trigger, PDB, network reach, single ownership — because each of those is
  // valid YAML when it is wrong, and the failure shows up as a cold start or a flapping replica count, not as an
  // apply error.
  const scaledObjects = docs.filter((doc) => doc.kind === "ScaledObject");

  // `$patch: delete` is how a kustomize overlay removes an object it inherits from base. It is not a manifest
  // (nothing applies it), so the validator reads it as the statement of intent it is: *this render does not contain
  // that object*. Without this the double-owner check would have to assume every overlay inherits every base object.
  const overlayDeletions = new Map();
  for (const [file, content] of files) {
    if (!/^deploy\/overlays\/[^/]+\/kustomization\.ya?ml$/.test(file)) continue;
    const dir = path.posix.dirname(file);
    const parsed = parseDocuments(content, file)[0]?.data ?? {};
    const deletions = [];
    for (const entry of asArray(parsed.patches)) {
      if (!isObject(entry)) continue;
      const patchText =
        typeof entry.path === "string" ? files.get(path.posix.join(dir, entry.path)) : entry.patch;
      if (typeof patchText !== "string") continue;
      for (const document of parseDocuments(patchText, `${file}#patch`)) {
        if (isObject(document.data) && document.data.$patch === "delete") {
          deletions.push({
            apiVersion: document.data.apiVersion,
            kind: document.data.kind,
            name: document.data.metadata?.name,
          });
        }
      }
    }
    overlayDeletions.set(dir, deletions);
  }
  // The deletion is trusted only for the exact object it names: same apiVersion, kind and name. A `$patch: delete`
  // written against `autoscaling/v1` does not remove an `autoscaling/v2` HPA (kustomize fails the render, but the
  // validator's "this overlay replaces that scaler" check must not believe it either).
  const deletesObject = (dir, apiVersion, kind, name) =>
    (overlayDeletions.get(dir) ?? []).some(
      (entry) => entry.apiVersion === apiVersion && entry.kind === kind && entry.name === name,
    );

  // One file owns the queue name; the scaler has to match it, or a rename detaches the scaler silently. The same
  // reason the connection-budget rule reads the pool size from packages/server/src/drizzle.ts instead of restating it.
  const queueSourceFile = "packages/server/src/kernel/runtime/bullmq-queues.ts";
  const queueSource = files.get(queueSourceFile);
  const evalQueueMatch = queueSource?.match(/\bEVAL:\s*["']([^"']+)["']/);
  const evalQueue = evalQueueMatch?.[1] ?? "{eval-runs}";
  // The prefix is BullMQ's default (`new Queue(name, …)` in kernel/runtime/bullmq-queue.ts sets no custom prefix)
  // and the state is the list a waiting job sits in. Both are asserted, not implied: `paused` and `delayed` are
  // different keys, so a scaler watching them would read 0 while work backs up.
  const evalQueueWaitList = `bull:${evalQueue}:wait`;
  const queueAddress = "dragonfly.noname.svc.cluster.local:6379";

  if (scaledObjects.length > 0 && queueSource === undefined) {
    err(
      "scaledobject-trigger-unverifiable",
      `${queueSourceFile} is not in the tree, so the scaler's queue identity cannot be verified — the check would compare the manifest against the guessed literal ${JSON.stringify(evalQueue)}. Validate from a full checkout (the file is optional only for a docs-only tree with no ScaledObject)`,
    );
  } else if (scaledObjects.length > 0 && !evalQueueMatch) {
    err(
      "scaledobject-queue-source",
      `${queueSourceFile} exists but its EVAL queue literal could not be read — the scaler's queue identity silently fell back to ${JSON.stringify(evalQueue)} and the trigger check would pass against a guess. Keep the \`EVAL: "…"\` form readable (or update this rule with the new one); the manifest, not the validator, must change when the queue is renamed`,
    );
  }

  if (scaledObjects.length === 0) {
    err(
      "missing-scaledobject",
      "no ScaledObject in the tree — the browser warm pool's production scaler (deploy/overlays/prod/warm-pool.yaml) is missing, so a production render keeps the CPU HPA whose signal cannot see the eval backlog",
    );
  }

  for (const scaler of scaledObjects) {
    const where = `${scaler.file}: ScaledObject/${scaler.name}`;
    const spec = scaler.data.spec ?? {};
    const targetRef = spec.scaleTargetRef;
    const targetName = targetRef?.name;
    const target = targetName ? workloadByKey.get(targetName) : undefined;
    if (
      !isObject(targetRef) ||
      targetRef.apiVersion !== "apps/v1" ||
      targetRef.kind !== "Deployment"
    ) {
      err(
        "scaledobject-target",
        `${where}: scaleTargetRef must be apiVersion apps/v1 / kind Deployment with a name in this tree (found ${JSON.stringify(targetRef)}) — a scaler pointed at the wrong object is a silent no-op`,
      );
    } else if (!target) {
      err(
        "scaledobject-target",
        `${where}: scaleTargetRef Deployment/${targetName} does not exist in this tree — the scaler would never find a pod to grow`,
      );
    }

    const min = spec.minReplicaCount;
    const max = spec.maxReplicaCount;
    if (!Number.isInteger(min) || min < 0) {
      err(
        "scaledobject-bounds",
        `${where}: minReplicaCount must be an integer >= 0 (found ${JSON.stringify(min)}) — KEDA rejects a fractional floor`,
      );
    }
    if (!Number.isInteger(max) || !Number.isInteger(min) || max <= min) {
      err(
        "scaledobject-bounds",
        `${where}: maxReplicaCount (${JSON.stringify(max)}) must be an integer greater than minReplicaCount (${JSON.stringify(min)})`,
      );
    }
    const polling = spec.pollingInterval;
    if (!Number.isInteger(polling) || polling < 1 || polling > 60) {
      err(
        "scaledobject-bounds",
        `${where}: pollingInterval must be an integer 1..60 seconds (found ${JSON.stringify(polling)}) — it is the only reaction time at the floor, so minutes-long polling is a pool that notices a sweep after it has started`,
      );
    }

    // The fallback HPA is the same policy on a different metric, and that claim is only true if the numbers match.
    // Compare the shapes a reader would notice: floor, ceiling, and both stabilization windows. A drift here is a
    // silent behaviour change between the KEDA environment and every other one.
    const fallback = hpas.find(
      (hpa) =>
        hpa.scope === "base" &&
        hpa.data.spec?.scaleTargetRef?.kind === "Deployment" &&
        hpa.data.spec?.scaleTargetRef?.name === targetName,
    );
    if (fallback) {
      const fallbackSpec = fallback.data.spec ?? {};
      const hpaScaleUp = fallbackSpec.behavior?.scaleUp ?? {};
      const hpaScaleDown = fallbackSpec.behavior?.scaleDown ?? {};
      const scalerBehavior = spec.advanced?.horizontalPodAutoscalerConfig?.behavior ?? {};
      // Numbers and policy lists, compared as strings so a policy-string pair and a numeric pair share one loop.
      for (const [label, scalerValue, hpaValue] of [
        ["minReplicas", min, fallbackSpec.minReplicas],
        ["maxReplicas", max, fallbackSpec.maxReplicas],
        [
          "scaleUp.stabilizationWindowSeconds",
          scalerBehavior.scaleUp?.stabilizationWindowSeconds,
          hpaScaleUp.stabilizationWindowSeconds,
        ],
        [
          "scaleDown.stabilizationWindowSeconds",
          scalerBehavior.scaleDown?.stabilizationWindowSeconds,
          hpaScaleDown.stabilizationWindowSeconds,
        ],
        ["scaleUp.selectPolicy", scalerBehavior.scaleUp?.selectPolicy, hpaScaleUp.selectPolicy],
        ["scaleUp.policies", policySignature(scalerBehavior.scaleUp), policySignature(hpaScaleUp)],
        [
          "scaleDown.policies",
          policySignature(scalerBehavior.scaleDown),
          policySignature(hpaScaleDown),
        ],
      ]) {
        if (String(scalerValue) !== String(hpaValue)) {
          err(
            "scaledobject-parity",
            `${where}: ${label} is ${JSON.stringify(scalerValue)} but the fallback ${fallback.file}: HorizontalPodAutoscaler/${fallback.name} uses ${JSON.stringify(hpaValue)} — the two mechanisms are documented as the same policy on a different metric, so change both (or change the claim)`,
          );
        }
      }
    }

    if (targetName === WARM_POOL_TARGET) {
      if (!Number.isInteger(min) || min < 1) {
        err(
          "scaledobject-warm-floor",
          `${where}: the warm pool's minReplicaCount must be >= 1 — minReplicaCount 0 is scale-to-zero, which hands the first eval after a bundle pointer move a cold Chromium start, exactly the latency V4 removes`,
        );
      }
      if (spec.idleReplicaCount !== undefined) {
        err(
          "scaledobject-warm-floor",
          `${where}: idleReplicaCount ${JSON.stringify(spec.idleReplicaCount)} scales the pool below its warm floor whenever the queue is quiet; remove it — the HPA scale-down window sizes the idle pool, it does not empty it`,
        );
      }
    }

    // Above the floor the generated HPA owns 1..N, so the idle behaviour is its scale-down window. KEDA's own
    // cooldownPeriod only governs the last-active→0 transition, which a warm-floor pool never takes; a scaler that
    // sets it and nothing else has stated an idle policy that is never executed. A scale-to-zero scaler (min 0) is
    // governed by cooldownPeriod instead, so the window is required only where the floor is >= 1.
    const isWarmFloorPool = Number.isInteger(min) && min >= 1;
    const scaleDown = spec.advanced?.horizontalPodAutoscalerConfig?.behavior?.scaleDown;
    const idleWindow = Number(scaleDown?.stabilizationWindowSeconds);
    if (isWarmFloorPool && (!Number.isFinite(idleWindow) || idleWindow < 300)) {
      err(
        "scaledobject-idle-behaviour",
        `${where}: advanced.horizontalPodAutoscalerConfig.behavior.scaleDown.stabilizationWindowSeconds must be >= 300 (found ${JSON.stringify(scaleDown?.stabilizationWindowSeconds)}) — with a warm floor the generated HPA owns scale-down, so this window is the only idle behaviour that exists`,
      );
    }

    const triggers = asArray(spec.triggers);
    if (triggers.length === 0) {
      err(
        "scaledobject-trigger",
        `${where}: no triggers — a ScaledObject without a trigger never scales`,
      );
    }
    for (const [index, trigger] of triggers.entries()) {
      if (!isObject(trigger)) {
        err("scaledobject-trigger", `${where} trigger[${index}]: trigger is not a mapping`);
        continue;
      }
      if (trigger.type !== "redis") {
        err(
          "scaledobject-trigger",
          `${where} trigger[${index}]: type ${JSON.stringify(trigger.type)} — the pool's signal is the eval queue (BullMQ on Dragonfly), so the redis list scaler is the trigger; a cpu/memory trigger is the HPA fallback's job, and a prometheus trigger would need the scaler to reach /metrics (forbidden below)`,
        );
      }
      const metadata = isObject(trigger.metadata) ? trigger.metadata : {};
      // The queue identity is asserted for the warm pool. A future scaler on another workload may read a different
      // queue, but it may not read the wrong *instance*: the queue and the evictable cache are separate services.
      const listName = String(metadata.listName ?? "");
      if (targetName === WARM_POOL_TARGET && listName !== evalQueueWaitList) {
        err(
          "scaledobject-trigger",
          `${where} trigger[${index}]: listName must be "${evalQueueWaitList}" (the wait list of BullMQ queue ${JSON.stringify(evalQueue)}, read from packages/server/src/kernel/runtime/bullmq-queues.ts) — found ${JSON.stringify(metadata.listName)}`,
        );
      }
      // Prefix and state are asserted separately from the exact key so the failure says which half is wrong.
      // `new Queue(name, …)` sets no custom prefix (kernel/runtime/bullmq-queue.ts), so the key starts `bull:`.
      if (targetName === WARM_POOL_TARGET && listName !== "" && !listName.startsWith("bull:")) {
        err(
          "scaledobject-trigger",
          `${where} trigger[${index}]: listName ${JSON.stringify(listName)} must use the BullMQ default prefix "bull:" (the app sets none) — another prefix watches a key that never receives a job, so the pool stays at its floor while runs queue`,
        );
      }
      // The state matters: `paused` and `delayed` are different list keys. A scaler watching them reads 0 while work
      // backs up — a documented limit of the waiting-list signal, not a size of zero.
      if (targetName === WARM_POOL_TARGET && listName !== "" && !listName.endsWith(":wait")) {
        err(
          "scaledobject-trigger",
          `${where} trigger[${index}]: listName ${JSON.stringify(listName)} must watch the ":wait" state — BullMQ keeps paused jobs in "paused" and retries in "delayed", which LLEN does not see, so those runs are temporarily invisible to the scale signal`,
        );
      }
      const listLength = Number(metadata.listLength);
      if (!Number.isFinite(listLength) || listLength < 1 || listLength > 1000) {
        err(
          "scaledobject-trigger",
          `${where} trigger[${index}]: listLength must be a positive number <= 1000 (found ${JSON.stringify(metadata.listLength)}) — it is jobs-per-replica; a fractional or zero value divides by zero or pins the floor`,
        );
      }
      const address = String(metadata.address ?? "");
      if (targetName === WARM_POOL_TARGET && address !== queueAddress) {
        err(
          "scaledobject-trigger",
          `${where} trigger[${index}]: address must be "${queueAddress}" — the queue instance, not the evictable cache instance (dragonfly-cache) and not a host outside this tree`,
        );
      }
      // A literal credential in a manifest is a secret in git. The only correct remedy is a TriggerAuthentication
      // with `secretTargetRef` (the operator reads the referenced Secret); the `*FromEnv` variants are resolved
      // against the *scale target's* env (the browser pod), which holds no credential and cannot be given one here.
      for (const key of ["username", "password"]) {
        if (metadata[key] !== undefined) {
          err(
            "scaledobject-credentials",
            `${where} trigger[${index}]: literal ${key} in trigger metadata is a credential committed to git; attach a TriggerAuthentication with secretTargetRef instead (a Secret in this namespace) — "${key}FromEnv" resolves against the scale target's env, not the operator's, so it cannot carry this credential`,
          );
        }
      }
    }

    if (target) {
      const missing = [];
      for (const container of containersOf(target.data)) {
        const name = container?.name ?? "<unnamed>";
        if (container?.resources?.requests?.cpu === undefined) missing.push(`${name}.requests.cpu`);
        if (container?.resources?.requests?.memory === undefined)
          missing.push(`${name}.requests.memory`);
        if (container?.resources?.limits?.memory === undefined)
          missing.push(`${name}.limits.memory`);
      }
      if (missing.length > 0) {
        err(
          "scaledobject-resources",
          `${where}: the pool's container(s) must declare requests.cpu, requests.memory and limits.memory (missing ${missing.join(", ")}) — a BestEffort browser is the first pod evicted under node pressure, and the memory ceiling is what makes the replica ceiling a capacity decision`,
        );
      }
    }

    const poolPdb = find("PodDisruptionBudget", targetName);
    if (!poolPdb) {
      err(
        "scaledobject-pdb",
        `${where}: no PodDisruptionBudget/${targetName} — the scaler decides how many pods exist and a drain decides how many may leave; with a floor of 1 and no budget a drain can take the whole pool`,
      );
    } else if (target && !selectorMatches(poolPdb.data.spec?.selector, target.labels)) {
      err(
        "scaledobject-pdb",
        `${where}: PodDisruptionBudget/${targetName} does not select the pool's pods, so it budgets nothing`,
      );
    }

    if (target && target.data.spec?.replicas !== undefined) {
      err(
        "scaledobject-replicas-owned",
        `${target.file}: ${target.kind}/${target.name} declares spec.replicas while ScaledObject/${scaler.name} owns it — the losing owner's value reappears on the next apply`,
      );
    }

    // A scaler with no wired consumer is a pool nothing uses: the eval job creates a browser observer only when its
    // endpoint is set (`packages/server/src/domains/eval/job.ts:101`). Two concrete halves are checked — the pool's
    // Service exists, and some Deployment carries an env value pointing at it — so deleting either side fails here
    // instead of being discovered as "the pool is warm and idle".
    if (targetName) {
      const poolService = find("Service", targetName);
      if (!poolService) {
        err(
          "scaledobject-consumer",
          `${where}: no Service/${targetName} — the pool has no stable endpoint, so no consumer can reach it; the Service is half of the wiring and the consumer's endpoint env is the other half`,
        );
      }
      const poolPort = Number(asArray(poolService?.data?.spec?.ports)[0]?.port);
      // Which names mean "this pool": the Service's short name, `name.namespace`, and the cluster FQDN. The
      // ScaledObject itself uses the FQDN form for the queue, so the consumer check must accept it too.
      const poolHosts = new Set(
        [targetName, `${targetName}.noname`, `${targetName}.noname.svc.cluster.local`].map((host) =>
          host.toLowerCase(),
        ),
      );
      const hasEndpoint = (workload) =>
        containersOf(workload.data).some((container) =>
          asArray(container?.env).some((entry) => {
            if (!isObject(entry) || typeof entry.value !== "string") return false;
            const parsed = parseEndpoint(entry.value);
            if (!parsed || !poolHosts.has(parsed.host)) return false;
            return !Number.isFinite(poolPort) || parsed.port === poolPort;
          }),
        );
      const deployments = workloads.filter(
        (workload) => workload.kind === "Deployment" && workload.key !== targetName,
      );
      // The consumer that matters is a process that drains queues, and only `RUN_WORKERS=true` does
      // (`platform/worker-runtime.ts`): the api pod sets `false` and never creates an eval job, so an endpoint there
      // is not wiring. No fallback to "any Deployment" — that fallback is exactly what let the decoy pass.
      const queueDrainers = deployments.filter((workload) =>
        containersOf(workload.data).some((container) =>
          asArray(container?.env).some(
            (entry) => entry?.name === "RUN_WORKERS" && String(entry?.value) === "true",
          ),
        ),
      );
      const wiredBy = queueDrainers.find(hasEndpoint);
      if (queueDrainers.length === 0) {
        err(
          "scaledobject-consumer",
          `${where}: no Deployment declares RUN_WORKERS="true", so there is no queue drainer to wire the pool to — the api sets "false" and never creates an eval job`,
        );
      } else if (!wiredBy) {
        err(
          "scaledobject-consumer",
          `${where}: no Deployment that runs background workers (RUN_WORKERS=true) sets a literal \`env\` value for Service/${targetName}:${Number.isFinite(poolPort) ? poolPort : "?"} (host accepted as "${targetName}" or "${targetName}.noname.svc.cluster.local"; a valueFrom reference is not followed by design) — the eval job creates no browser observer without EVAL_CDP_ENDPOINT (packages/server/src/domains/eval/job.ts:101), so this pool would be sized and never used. Wire the consumer (the worker's env) in the same change as the scaler`,
        );
      }
    }

    // A manifest nothing applies is a claim, not a control. base/ files are covered by the kustomization-coverage
    // rule below; an overlay's own resources are not, and the warm pool's scaler is exactly the kind of object that
    // would be validated while never being applied (it lives only in the production overlay).
    if (scaler.scope === "overlay") {
      const overlayKustomization = `${path.posix.dirname(scaler.file)}/kustomization.yaml`;
      const overlaySource = files.get(overlayKustomization);
      // Kustomize accepts `- warm-pool.yaml`, `- ./warm-pool.yaml` and `- sub/../warm-pool.yaml` as the same
      // resource; resolve each entry against the overlay directory so a spelling change is not reported as an
      // unapplied manifest.
      const overlayResources = overlaySource
        ? asArray(parseDocuments(overlaySource, overlayKustomization)[0]?.data?.resources).map(
            (resource) =>
              path.posix.normalize(
                path.posix.join(path.posix.dirname(scaler.file), String(resource)),
              ),
          )
        : [];
      if (!overlayResources.includes(path.posix.normalize(scaler.file))) {
        err(
          "kustomization-coverage",
          `${scaler.file} is not listed in ${overlayKustomization} — a ScaledObject nothing applies is a claim, not a control`,
        );
      }
    }

    // One Deployment, one controller for spec.replicas. Base carries the fallback HPA; an overlay that adds a
    // ScaledObject must delete that HPA in the same overlay, or a production render runs both and the replica count
    // flickers between them. This is the executable form of "whoever adds it must delete the corresponding HPA".
    const scalerScope = path.posix.dirname(scaler.file);
    const inheritedHpas = hpas.filter(
      (hpa) =>
        hpa.data.spec?.scaleTargetRef?.kind === "Deployment" &&
        hpa.data.spec?.scaleTargetRef?.name === targetName,
    );
    for (const hpa of inheritedHpas) {
      if (
        scaler.scope === "base" ||
        !deletesObject(scalerScope, hpa.data.apiVersion, "HorizontalPodAutoscaler", hpa.name)
      ) {
        err(
          "autoscaler-double-owner",
          `${where}: ${hpa.file}: HorizontalPodAutoscaler/${hpa.name} also targets Deployment/${targetName} — one Deployment's spec.replicas would have two controllers. The HPA is the no-KEDA fallback; the overlay that adds the ScaledObject must delete it with a \`$patch: delete\` patch`,
        );
      }
    }
  }

  // ── the scaler's network reach ─────────────────────────────────────────────────────────────────────────────
  // The KEDA operator holds cluster-wide RBAC, so its network reach is the control that bounds it: it may read the
  // queue (that is the scale signal) and nothing else. A prometheus-triggered scaler would have needed the API's
  // /metrics; that is why the queue is the signal and why the API edge is forbidden rather than merely unused.
  const kedaIngressPeers = [];
  for (const policy of policies) {
    if (!isObject(policy.spec.podSelector)) continue;
    for (const [index, rule] of policy.ingress.entries()) {
      for (const peer of rulePeers(rule, "Ingress")) {
        if (!peerNamesKedaNamespace(peer)) continue;
        kedaIngressPeers.push({ policy, rule, peer, index });
        const queuePod = workloadByKey.get("dragonfly");
        const selectsQueue =
          queuePod !== undefined && selectorMatches(policy.spec.podSelector, queuePod.labels);
        const ports = rulePorts(rule);
        const onlyQueuePort =
          Array.isArray(rule.ports) &&
          rule.ports.length > 0 &&
          ports.length === rule.ports.length &&
          ports.every((port) => port === 6379);
        if (!isKedaQueueClientPeer(peer) || !selectsQueue || !onlyQueuePort) {
          err(
            "scaler-network-forbidden",
            `${policyName(policy)} ${`ingress[${index}]`}: grants the \`keda\` namespace ${JSON.stringify(peer)} — the operator may reach the queue (dragonfly:6379) and nothing else. It runs with cluster-wide RBAC; a namespace-wide peer, another port or another target (the API in particular) turns a scaler into a reachability path`,
          );
        }
      }
    }
    // Nothing in this namespace needs to call *into* the operator: it is a client of the queue, not a service.
    for (const rule of policy.egress) {
      for (const peer of rulePeers(rule, "Egress")) {
        if (!peerNamesKedaNamespace(peer)) continue;
        err(
          "scaler-network-forbidden",
          `${policyName(policy)}: egress grants the \`keda\` namespace ${JSON.stringify(peer)} — nothing in noname talks to the scaler; the dependency points the other way`,
        );
      }
    }
  }

  const queueWorkload = workloadByKey.get("dragonfly");
  const scalerEdgeGranted =
    queueWorkload !== undefined &&
    policies.some(
      (policy) =>
        policy.scope === "base" &&
        isObject(policy.spec.podSelector) &&
        selectorMatches(policy.spec.podSelector, queueWorkload.labels) &&
        policy.ingress.some(
          (rule) =>
            ruleGrantsPort(rule, 6379) &&
            rulePeers(rule, "Ingress").some((peer) => isKedaQueueClientPeer(peer)),
        ),
    );

  if (scaledObjects.length > 0) {
    if (!scalerEdgeGranted) {
      err(
        "scaler-network",
        "the KEDA operator cannot reach the eval queue: NetworkPolicy/netpol-dragonfly must allow an ingress peer with namespaceSelector {kubernetes.io/metadata.name: keda} + podSelector {app.kubernetes.io/name: keda-operator} on port 6379 — without it the scaler reports no metrics and the pool never grows past its floor",
      );
    } else {
      reportedEdges.push("keda-operator -> dragonfly:6379");
    }
  } else if (kedaIngressPeers.length > 0) {
    err(
      "scaler-network-orphan",
      `${kedaIngressPeers.map((entry) => policyName(entry.policy)).join(", ")} allows the \`keda\` namespace, but the tree has no ScaledObject — the edge outlived the object that justified it`,
    );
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
          `${workload.file}: ${workload.kind}/${workload.name} container ${name} is missing ${missing.join(", ")}${
            requests.cpu === undefined && workload.key === "api"
              ? " (an HPA cannot compute utilization without requests.cpu)"
              : ""
          }`,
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
    for (const probe of ["startupProbe", "readinessProbe"]) {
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
    // A TCP liveness probe cannot detect a wedged Chromium (the listening socket survives a deadlocked renderer), and
    // restarting is the worst response to a busy one — it kills in-flight evals. If a real check appears later
    // (/pressure returning a healthy code), this rule should be relaxed deliberately, with that check in hand.
    if (isObject(container?.livenessProbe)) {
      err(
        "probe-browser-liveness",
        "Deployment/browser: remove the livenessProbe — TCP on CDP passes for a hung browser, and a restart kills in-flight evals; recovery belongs to the eval worker's per-run timeout",
      );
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
    // Hardening: a digest, not a floating tag — the store's image must not change under a restart — and a
    // non-root/no-capability container, so the namespace can eventually enforce `restricted` (the one root
    // initContainer that local-path forces is a documented exception, removed by deploy/overlays/prod).
    if (typeof container?.image !== "string" || !container.image.includes("@sha256:")) {
      err(
        "s3-hardening",
        `Deployment/s3: the store's image must be pinned by digest (found ${JSON.stringify(container?.image)})`,
      );
    }
    const context = container?.securityContext ?? {};
    const dropped = asArray(context.capabilities?.drop).map(String);
    if (context.runAsNonRoot !== true || !dropped.includes("ALL")) {
      err(
        "s3-hardening",
        "Deployment/s3: the s3rver container needs runAsNonRoot: true and capabilities.drop: [ALL] — it serves files and needs no privilege",
      );
    }
  }

  // ── Postgres connection budget ───────────────────────────────────────────────────────────────────────────
  // The pool size lives in code (packages/server/src/drizzle.ts: `postgres(url, { max: 10 })`) and the replica
  // ceiling in the HPA, while the server's limit is a manifest argument. Three places, one budget: when they
  // disagree the symptom is `sorry, too many clients already` under load, which looks like an API outage rather
  // than a sizing mistake. This rule recomputes the arithmetic from all three.
  const RESERVED_CONNECTIONS = 45; // zitadel ~25 + keto ~10 + nango ~10 (their own pools; see postgres.yaml)
  const JOB_CONNECTIONS = 5; // migrate/retention/backup — one each, the dump opens two
  const poolSource = files.get("packages/server/src/drizzle.ts");
  const poolMatch = poolSource?.match(/postgres\([^)]*max:\s*(\d+)/);
  const poolMax = poolMatch ? Number(poolMatch[1]) : 10;
  const postgresDeployment = deployment("postgres");
  const postgresArgs = asArray(postgresDeployment?.data?.spec?.template?.spec?.containers).flatMap(
    (container) => asArray(container.args),
  );
  const maxConnections = Number(
    String(postgresArgs.find((argument) => String(argument).includes("max_connections=")) ?? "")
      .split("max_connections=")[1]
      ?.replace(/[^0-9].*$/, ""),
  );
  if (!Number.isFinite(maxConnections) || maxConnections <= 0) {
    err(
      "db-connection-budget",
      "Deployment/postgres does not set `-c max_connections`: the server default (100) is below what the autoscaled API alone can open, and the failure only appears under load",
    );
  } else {
    const apiHpa = find("HorizontalPodAutoscaler", "api");
    const apiMax = Number(apiHpa?.data?.spec?.maxReplicas ?? 1);
    const workerReplicas = Number(deployment("worker")?.data?.spec?.replicas ?? 1);
    const worstCase =
      apiMax * poolMax + workerReplicas * poolMax + RESERVED_CONNECTIONS + JOB_CONNECTIONS;
    if (worstCase > maxConnections) {
      err(
        "db-connection-budget",
        `Postgres allows ${maxConnections} connections but the worst case is ${worstCase} ` +
          `(api ${apiMax}×${poolMax} + worker ${workerReplicas}×${poolMax} + ${RESERVED_CONNECTIONS} reserved + ${JOB_CONNECTIONS} jobs) ` +
          "— raise max_connections in deploy/base/infra/postgres.yaml (and its budget comment) or lower the api HPA ceiling",
      );
    }
  }

  // ── the client image ────────────────────────────────────────────────────────────────────────────────────
  // nginx resolves upstream hostnames when it loads its config, so a `proxy_pass` to a Service that does not exist
  // is not a fallback — the container exits and every probe fails. That happened here: the client crashlooped on
  // `http://edge:8787` (the edge is a Cloudflare Worker, not an in-cluster Service), so the `/` readiness and
  // liveness probes and the HPA were all moot. Routing `/api` belongs to the edge and the ingress.
  const nginx = files.get("deploy/client/nginx.conf");
  if (nginx) {
    // Comments describe the failure; only live directives are checked.
    const directives = nginx
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    for (const match of directives.matchAll(/proxy_pass\s+https?:\/\/([A-Za-z0-9._-]+)/g)) {
      const host = match[1];
      if (host.includes(".") || host === "localhost") continue;
      if (!find("Service", host)) {
        err(
          "nginx-upstream",
          `deploy/client/nginx.conf proxies to http://${host}, which is not a Service in this tree — nginx exits at config load and the client never becomes Ready; route the path at the edge or the ingress instead`,
        );
      }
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
    // Retention must not scrape a human-formatted CLI table. `aws s3 ls` prints `PRE <stamp>/` with leading
    // padding, so a `read -r _ _ name` loop yields an empty name, the `*/` case never matches, and the prune is a
    // silent no-op that looks like it ran (this exact bug shipped in round 1). The fix is to ask the API for the
    // field (`list-objects-v2 --query`), and the rule keeps it that way instead of testing a parser that should not
    // exist. `s3 ls` for existence checks is fine — its exit status is not a table.
    // Shell line continuations are joined first: `s3 ls ... \` + newline + `| while read` is one pipeline, and a
    // line-oriented regex would miss exactly the shape that shipped in round 1.
    const flatScript = script.replace(/\\\r?\n\s*/g, " ");
    const scrapePatterns = [
      /s3\s+ls[^|]*\|\s*(?:while|read|xargs|awk|grep|sed|tail|head)/,
      /for\s+\w+\s+in\s+\$\([^)]*s3\s+ls/,
    ];
    for (const pattern of scrapePatterns) {
      if (pattern.test(flatScript)) {
        err(
          "backup-prune-parsing",
          "CronJob/postgres-backup: the prune parses `aws s3 ls` output — use `s3api list-objects-v2 --query 'CommonPrefixes[].Prefix'`, which returns the field instead of a padded table",
        );
        break;
      }
    }
    if (script.includes("prune") && !script.includes("list-objects-v2")) {
      err(
        "backup-prune-listing",
        "CronJob/postgres-backup: the prune does not enumerate prefixes with `list-objects-v2` — a prune with no listing cannot remove anything",
      );
    }
    if (!/pruned[^\n]*expired|expired[^\n]*pruned/.test(script)) {
      err(
        "backup-prune-selfcheck",
        "CronJob/postgres-backup: the prune has no self-check (compare the number selected with the number removed and fail when they differ) — a silent no-op fills the bucket until the backup cannot write",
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
      // A restore runbook that cannot actually restore is the failure mode this lane exists to prevent:
      //   - the autoscaler owns spec.replicas now, so "scale to 0" alone is reverted mid-restore;
      //   - the dump has no role passwords (`--no-role-passwords`), so a cold cluster needs ALTER ROLE from the Secret.
      for (const [required, why] of [
        ["delete hpa", "park the HPA before scaling the writers to 0 (the HPA owns spec.replicas)"],
        [
          "ALTER ROLE",
          "reset the role password after a cold-cluster restore (the dump has no passwords)",
        ],
        ["globals", "load the role/global dump first"],
        ["s3-mirror", "say how the object store is restored alongside the database"],
      ]) {
        if (!restore.includes(required)) {
          err(
            "restore-runbook",
            `deploy/base/backup/RESTORE.md does not cover ${why} (no "${required}")`,
          );
        }
      }
      // The step that only runs when everything is already broken must be mechanically right, not merely present.
      // `psql -c` sends its argument to the server verbatim: psql variables (`:'pw'`) are client-side and are never
      // interpolated, so that form fails with a syntax error — in the one place where a retry costs an outage.
      // Only fenced code blocks are commands; the prose deliberately quotes the broken form to explain it.
      const restoreCommands = fencedBlocks(restore).join("\n");
      if (/psql[^\n]*-c[^\n]*:'/.test(restoreCommands)) {
        err(
          "restore-password-interpolation",
          "deploy/base/backup/RESTORE.md resets the password with `psql -c` and a psql variable (`:'pw'`) — psql never interpolates variables in -c, so the step fails; feed the statement on stdin (`psql … <<'SQL'` with `\\getenv` and `:var`) and keep the secret out of argv",
        );
      }
      // Comments inside a fence mention `\getenv` to explain it; only executed lines count.
      const restoreCode = restoreCommands
        .split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");
      if (restoreCode.includes("ALTER ROLE") && !/\\getenv|-f -/.test(restoreCode)) {
        err(
          "restore-password-stdin",
          "deploy/base/backup/RESTORE.md resets a role password without a stdin form (`psql … <<'SQL'` using `\\getenv`, or `-f -`) — `-c` cannot interpolate, and `-v pw=…` puts the secret in argv",
        );
      }
    }
  }
  // A browser ipBlock must be the documented "internet minus private" form and nothing else. A narrow public CIDR
  // would satisfy "there is an ipBlock" while granting a single host, and a private CIDR is the SSRF property
  // failing — both are worth naming here rather than leaving to inference.
  const browserWorkload = workloadByKey.get("browser");
  if (browserWorkload) {
    for (const policy of targetPolicies(browserWorkload, "Egress")) {
      for (const rule of policy.egress) {
        for (const peer of rulePeers(rule, "Egress")) {
          if (!isObject(peer?.ipBlock)) continue;
          if (peer.ipBlock.cidr !== "0.0.0.0/0") {
            err(
              "browser-egress-ipblock",
              `${policy.file}: NetworkPolicy/${policy.name} gives the browser ipBlock ${peer.ipBlock.cidr} — the browser reaches the public internet and nothing else; a narrower block belongs in a review, not in this rule`,
            );
          }
        }
      }
    }
  }

  // A ClickHouse backup is either real or absent. Matching the object's *name* was the round-1 gap: a CronJob called
  // `clickhouse-backup` running `true` satisfied the gate while backing nothing up.
  const clickhouseBackup = docs.find(
    (doc) => doc.kind === "CronJob" && /clickhouse/i.test(doc.name) && /backup/i.test(doc.name),
  );
  if (clickhouseBackup) {
    const script = containersOf(clickhouseBackup.data)
      .map((container) => [...asArray(container.command), ...asArray(container.args)].join("\n"))
      .join("\n");
    const realTool =
      /clickhouse-backup|clickhouse-client[^\n]*BACKUP|BACKUP\s+(?:TABLE|DATABASE)/i.test(script);
    const destination = /s3:\/\/|Disk\(|--remote-path|S3_BUCKET/i.test(script);
    if (!realTool || !destination) {
      err(
        "clickhouse-backup-method",
        `CronJob/${clickhouseBackup.name} does not actually back ClickHouse up: it must invoke a real tool (clickhouse-backup or clickhouse-client ... BACKUP TABLE/DATABASE) and name a destination (s3:// or Disk(...))`,
      );
    }
  }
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
        "backup-tool:",
        "verified-restore:",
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

  // ── the object store ─────────────────────────────────────────────────────────────────────────────────────
  // Assets and replay chunks are not re-derivable from any database row, so "R2 is durable" is not a backup: an
  // accidental delete is replicated at R2's own redundancy level. Either a mirror Job exists, or the gap is a
  // recorded decision with a trigger — the ClickHouse precedent, applied to data that actually cannot be rebuilt.
  const mirror = find("CronJob", "s3-mirror");
  if (!mirror) {
    const decision = files.get("deploy/base/backup/DECISION-OBJECT-STORE.md");
    if (!decision) {
      err(
        "object-store-undecided",
        "no CronJob/s3-mirror and no deploy/base/backup/DECISION-OBJECT-STORE.md — the object store has no backup and no recorded reason",
      );
    } else {
      for (const required of ["decision:", "status: accepted", "review-trigger:"]) {
        if (!decision.includes(required)) {
          err(
            "object-store-decision",
            `DECISION-OBJECT-STORE.md is missing the ${JSON.stringify(required)} marker`,
          );
        }
      }
      if (!/versioning|replication/i.test(decision)) {
        err(
          "object-store-decision",
          "DECISION-OBJECT-STORE.md does not name the bucket-level durability control (versioning/replication) that replaces the mirror",
        );
      }
    }
  } else {
    const script = containersOf(mirror.data)
      .map((container) => [...asArray(container.command), ...asArray(container.args)].join("\n"))
      .join("\n");
    if (!/s3\s+sync|cp\s+--recursive/.test(script)) {
      err(
        "object-store-mirror",
        "CronJob/s3-mirror: the Job does not copy objects (`s3 sync` or `cp --recursive`)",
      );
    }
    if (!script.includes("list-objects-v2")) {
      err(
        "object-store-mirror",
        "CronJob/s3-mirror: the mirror's prune does not enumerate prefixes with `list-objects-v2`",
      );
    }
    if (!/pruned[^\n]*expired|expired[^\n]*pruned/.test(script)) {
      err(
        "object-store-mirror",
        "CronJob/s3-mirror: the prune has no selected-vs-removed self-check",
      );
    }
    if (!script.includes("RETENTION_DAYS")) {
      err("object-store-mirror", "CronJob/s3-mirror: retention is not driven by RETENTION_DAYS");
    }
    const env = containersOf(mirror.data).flatMap((container) => asArray(container.env));
    if (
      !env.some(
        (entry) => entry?.name === "MIRROR_BUCKETS" && String(entry.value ?? "").trim() !== "",
      )
    ) {
      err(
        "object-store-mirror",
        "CronJob/s3-mirror: MIRROR_BUCKETS is empty — the mirror has nothing to copy",
      );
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

  // ── the production overlay ──────────────────────────────────────────────────────────────────────────────
  // It carries three facts that must not be lost: the local-only loopback sidecars are gone, the object-store
  // endpoint is pinned to R2's host (a copy-pasted S3 URL from another provider would silently take the backups),
  // and the root chown init container is replaced by fsGroup so the namespace can enforce `restricted`.
  const prodOverlay = files.get("deploy/overlays/prod/kustomization.yaml");
  if (!prodOverlay) {
    err(
      "prod-overlay",
      "deploy/overlays/prod/kustomization.yaml is missing — the production contract (R2 endpoint pin, no localhost sidecars, restricted-clean storage) has nowhere to live",
    );
  } else {
    // Only live directives count: the file's header explains each decision and would otherwise satisfy its own check.
    const prodDirectives = prodOverlay
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    if (!prodDirectives.includes("../../base")) {
      err("prod-overlay", "deploy/overlays/prod must build on ../../base rather than restating it");
    }
    if (!/value:\s*https:\/\/[A-Za-z0-9._-]*\.r2\.cloudflarestorage\.com/.test(prodDirectives)) {
      err(
        "prod-overlay",
        "deploy/overlays/prod does not pin the object-store endpoint to an R2 host — production storage must be a named host, not whatever the environment exports (a copy-pasted S3 URL would silently take the backups)",
      );
    }
    if (!/name:\s*localhost-proxy[\s\S]*?\$patch:\s*delete/.test(prodDirectives)) {
      err(
        "prod-overlay",
        "deploy/overlays/prod does not delete the `localhost-proxy` sidecar — the loopback identity proxy is a laptop workaround and must not run in a real environment",
      );
    }
    if (!/fsGroup:\s*1000/.test(prodDirectives)) {
      err(
        "prod-overlay",
        "deploy/overlays/prod does not set fsGroup: 1000 — the root chown init container that local-path forces has to be replaced for the namespace to enforce `restricted`",
      );
    }
  }

  // ── the environment contract ───────────────────────────────────────────────────────────────────────────────
  // Two absence/presence properties, not topology, so they are read off the tree text:
  //   1. `base/` must not choose an environment — local says development, prod says production, and "which mode is
  //      this tree?" has exactly one answer per render;
  //   2. the production overlay must name a source for every value `assertEnvContract()` refuses to start without
  //      (`config/production-env.json`). Names only: a value in a manifest is a secret in git.
  // Both rules fail on the committed tree only if the two lists drift, which `env-contract.test.ts` also guards.
  const baseEnv = /^[ \t]*(?:-[ \t]*)?\{?[ \t]*name:[ \t]*NODE_ENV\b/m;
  for (const [file, content] of files) {
    if (!file.startsWith("deploy/base/") || !/\.ya?ml$/.test(file)) continue;
    if (baseEnv.test(content)) {
      err(
        "env-in-base",
        `${file} names NODE_ENV — the environment is an overlay fact (local: development, prod: production); base/ must stay environment-agnostic`,
      );
    }
  }

  const prodEnvOverlayFile = "deploy/overlays/prod/kustomization.yaml";
  const prodEnvOverlay = files.get(prodEnvOverlayFile);
  if (!prodEnvOverlay) {
    err(
      "prod-env-contract",
      `${prodEnvOverlayFile} is missing — the production render cannot be validated`,
    );
  } else if (!/name:[ \t]*NODE_ENV\b[^\n]*\bvalue:[ \t]*"?production"?/m.test(prodEnvOverlay)) {
    err(
      "prod-env-contract",
      `${prodEnvOverlayFile} does not set NODE_ENV=production — the production render would run the development branches`,
    );
  } else {
    let required = [];
    try {
      const contract = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, "config", "production-env.json"), "utf8"),
      );
      required = Object.keys(contract.requiredInProduction ?? {});
    } catch (cause) {
      err("prod-env-contract", `config/production-env.json is unreadable: ${String(cause)}`);
    }
    const unsourced = required.filter(
      (key) => !new RegExp(`\\bkey:[ \\t]*["']?${key}["']?\\b`).test(prodEnvOverlay),
    );
    if (unsourced.length > 0) {
      err(
        "prod-env-contract",
        `${prodEnvOverlayFile} names no source for ${unsourced.length} contract key(s): ${unsourced.join(", ")} — reference each from the noname-env Secret (names only)`,
      );
    }
  }

  const stats = {
    manifests: [...files.keys()].filter((file) => /\.ya?ml$/.test(file)).length,
    networkPolicies: policies.length,
    hpAs: hpas.length,
    scaledObjects: scaledObjects.length,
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
      else if (
        /\.(ya?ml|md|conf)$/.test(entry.name) &&
        full.includes(`${path.sep}deploy${path.sep}`)
      ) {
        files.set(
          path.relative(root, full).split(path.sep).join("/"),
          fs.readFileSync(full, "utf8"),
        );
      }
    }
  };
  walk(path.join(root, "deploy"));
  // The BOM rule's cited failure was a *script*: `node --check` rejects a BOM before `#!`, and the two check-deploy
  // files began with one while passing every other gate. A deploy-only scan would leave that regression uncovered, so
  // the scan includes the scripts this lane owns. (`docs/**` is deliberately not scanned: this validator's subject is
  // the deployment tree, and a BOM in someone else's prose is not a deploy failure.)
  const scriptsDir = path.join(root, "scripts");
  if (fs.existsSync(scriptsDir)) {
    for (const entry of fs.readdirSync(scriptsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".mjs")) {
        files.set(
          `scripts/${entry.name}`,
          fs.readFileSync(path.join(scriptsDir, entry.name), "utf8"),
        );
      }
    }
  }
  // The Postgres pool size is not a manifest value, so the connection-budget rule reads the one file that owns it.
  // Optional: a checkout without the server package (a docs-only worktree) still validates the manifests.
  const poolSource = path.join(root, "packages", "server", "src", "drizzle.ts");
  if (fs.existsSync(poolSource)) {
    files.set("packages/server/src/drizzle.ts", fs.readFileSync(poolSource, "utf8"));
  }
  // Same reasoning for the warm pool's trigger: the queue name is code (`BULLMQ_QUEUES.EVAL`), not a manifest, and a
  // scaler watching a list that no worker writes is a pool that never grows. Optional for the same reason.
  const queuesSource = path.join(
    root,
    "packages",
    "server",
    "src",
    "kernel",
    "runtime",
    "bullmq-queues.ts",
  );
  if (fs.existsSync(queuesSource)) {
    files.set(
      "packages/server/src/kernel/runtime/bullmq-queues.ts",
      fs.readFileSync(queuesSource, "utf8"),
    );
  }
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
      `${stats.forbiddenEdges} forbidden), ${stats.hpAs} HPAs, ${stats.scaledObjects} ScaledObject(s), ` +
      `${stats.pdbs} PDBs, ${stats.cronJobs} CronJobs, ` +
      `${stats.containers} containers with requests/limits, ${stats.manifests} manifests`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
