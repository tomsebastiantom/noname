#!/usr/bin/env node
/**
 * Tests for scripts/check-deploy.mjs (E4 deploy topology).
 *
 * The point of this file is *not* "the tree passes" — it is that every rule in the validator fails when the thing
 * it protects is broken. A validator nobody has seen fail is a validator that may be checking nothing, so each test
 * below starts from the committed tree, breaks exactly one thing, and asserts the named rule fires with a message
 * that says what an operator has to fix.
 *
 * Run with: `node --test scripts/check-deploy.test.mjs`
 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadTree, parseDocuments, validate } from "./check-deploy.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TREE = loadTree(ROOT);

const rulesOf = (result) => result.errors.map((error) => error.rule);
const textOf = (result) =>
  result.errors.map((error) => `${error.rule}: ${error.message}`).join("\n");

function mutate(edit) {
  const files = new Map(TREE);
  edit(files);
  return validate(files);
}

/** Delete a whole manifest file (the "a required policy is absent" case). */
function withoutFile(file) {
  return mutate((files) => {
    assert.ok(files.has(file), `${file} must exist in the tree`);
    files.delete(file);
  });
}

/** Remove one document from a multi-document file, by a predicate over its text. */
function withoutDocument(file, predicate) {
  return mutate((files) => {
    const content = files.get(file);
    assert.ok(content, `${file} must exist in the tree`);
    const chunks = content.split("\n---\n");
    const kept = chunks.filter((chunk) => !predicate(chunk));
    assert.equal(
      kept.length,
      chunks.length - 1,
      `expected exactly one document in ${file} to match`,
    );
    files.set(file, kept.join("\n---\n"));
  });
}

/** Replace one literal string, asserting it was there exactly once (a silent no-op test is a passed test). */
function replaceIn(file, from, to) {
  return mutate((files) => {
    const content = files.get(file);
    assert.ok(content, `${file} must exist in the tree`);
    const occurrences = content.split(from).length - 1;
    assert.equal(
      occurrences,
      1,
      `expected exactly one occurrence of ${JSON.stringify(from)} in ${file}`,
    );
    files.set(file, content.replace(from, to));
  });
}

function mustFail(result, rule) {
  assert.ok(
    rulesOf(result).includes(rule),
    `expected rule "${rule}"; got: ${[...new Set(rulesOf(result))].join(", ") || "(no errors)"}`,
  );
}

test("the committed tree is valid", () => {
  const result = validate(TREE);
  assert.deepEqual(result.errors, [], textOf(result));
  assert.ok(result.stats.networkPolicies >= 20, "the policy tree is present");
  assert.equal(result.stats.requiredEdges, 37);
  assert.ok(result.edges.includes("api -> postgres:5432"));
  assert.ok(result.edges.includes("ingress-controller -> client:80"));
});

// ── absent objects ────────────────────────────────────────────────────────────────────────────────────────────

test("fails when api's egress policy is absent (api cannot reach its data tier)", () => {
  const result = withoutFile("deploy/base/network/31-api-egress.yaml");
  mustFail(result, "edge-missing");
  const text = textOf(result);
  assert.match(text, /api -> postgres:5432 is not granted by api's egress/);
  assert.match(text, /api -> browser:3000/);
});

test("fails when the data tier's ingress policy is absent (the target side of every edge)", () => {
  const result = withoutFile("deploy/base/network/50-infra-data.yaml");
  mustFail(result, "edge-missing");
  assert.match(textOf(result), /api -> postgres:5432 is not granted by postgres's ingress/);
  mustFail(result, "policy-coverage");
});

test("fails when the api HPA is absent", () => {
  const result = withoutDocument(
    "deploy/base/autoscaling.yaml",
    (chunk) => chunk.includes("kind: HorizontalPodAutoscaler") && chunk.includes("name: api"),
  );
  mustFail(result, "missing-hpa");
  assert.match(textOf(result), /HorizontalPodAutoscaler\/api/);
});

test("fails when the browser PDB is absent", () => {
  const result = withoutDocument(
    "deploy/base/disruption.yaml",
    (chunk) => chunk.includes("kind: PodDisruptionBudget") && chunk.includes("name: browser"),
  );
  mustFail(result, "missing-pdb");
});

test("fails when the Postgres backup CronJob is absent", () => {
  const result = withoutFile("deploy/base/backup/postgres-backup.yaml");
  mustFail(result, "missing-backup");
  mustFail(result, "kustomization-resource");
});

test("fails when ClickHouse has no backup and no recorded decision", () => {
  const result = mutate((files) => files.delete("deploy/base/backup/DECISION-CLICKHOUSE.md"));
  mustFail(result, "clickhouse-backup-undecided");
});

test("a ClickHouse backup CronJob makes the decision document unnecessary", () => {
  const result = mutate((files) => {
    files.delete("deploy/base/backup/DECISION-CLICKHOUSE.md");
    files.set(
      "deploy/base/backup/clickhouse-backup.yaml",
      [
        "apiVersion: batch/v1",
        "kind: CronJob",
        "metadata:",
        "  name: clickhouse-backup",
        "  namespace: noname",
        "spec:",
        '  schedule: "0 3 * * *"',
        "  jobTemplate:",
        "    spec:",
        "      template:",
        "        spec:",
        "          containers:",
        "            - name: backup",
        "              image: altinity/clickhouse-backup:2.5.0",
        "              resources:",
        "                requests: { cpu: 50m, memory: 128Mi }",
        "                limits: { memory: 256Mi }",
      ].join("\n"),
    );
  });
  assert.ok(!rulesOf(result).includes("clickhouse-backup-undecided"), textOf(result));
});

// ── NetworkPolicy shape ──────────────────────────────────────────────────────────────────────────────────────

test("fails when a NetworkPolicy has no podSelector (it would silently select the whole namespace)", () => {
  const result = replaceIn(
    "deploy/base/network/40-browser.yaml",
    "spec:\n  podSelector:\n    matchLabels: { app: browser }\n  policyTypes: [Ingress, Egress]",
    "spec:\n  policyTypes: [Ingress, Egress]",
  );
  mustFail(result, "netpol-podselector");
  assert.match(textOf(result), /defaults to \{\} and applies the policy to every pod/);
});

test("fails on an empty peer (from: [{}] allows every pod in the namespace)", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/99-empty-peer.yaml",
      [
        "apiVersion: networking.k8s.io/v1",
        "kind: NetworkPolicy",
        "metadata: { name: netpol-empty-peer, namespace: noname }",
        "spec:",
        "  podSelector: { matchLabels: { app: postgres } }",
        "  policyTypes: [Ingress]",
        "  ingress:",
        "    - from:",
        "        - {}",
        "      ports:",
        "        - { protocol: TCP, port: 5432 }",
      ].join("\n"),
    ),
  );
  mustFail(result, "no-namespace-wide-allow");
  assert.match(textOf(result), /empty peer \(\{\}\) allows every pod in the namespace/);
});

test("fails on a namespaceSelector without a podSelector", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/99-wide-namespace.yaml",
      [
        "apiVersion: networking.k8s.io/v1",
        "kind: NetworkPolicy",
        "metadata: { name: netpol-wide-namespace, namespace: noname }",
        "spec:",
        "  podSelector: { matchLabels: { app: client } }",
        "  policyTypes: [Ingress]",
        "  ingress:",
        "    - from:",
        "        - namespaceSelector:",
        "            matchLabels: { kubernetes.io/metadata.name: ingress-nginx }",
        "      ports:",
        "        - { protocol: TCP, port: 80 }",
      ].join("\n"),
    ),
  );
  mustFail(result, "no-namespace-wide-allow");
});

test("fails on an allow policy whose podSelector is empty (namespace-wide allow)", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/99-wide-pods.yaml",
      [
        "apiVersion: networking.k8s.io/v1",
        "kind: NetworkPolicy",
        "metadata: { name: netpol-wide-pods, namespace: noname }",
        "spec:",
        "  podSelector: {}",
        "  policyTypes: [Egress]",
        "  egress:",
        "    - to:",
        "        - podSelector: { matchLabels: { app: postgres } }",
        "      ports:",
        "        - { protocol: TCP, port: 5432 }",
      ].join("\n"),
    ),
  );
  mustFail(result, "no-namespace-wide-allow");
  assert.match(textOf(result), /a policy with rules and an empty podSelector/);
});

test("fails on 0.0.0.0/0 without an except list", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/99-open-internet.yaml",
      [
        "apiVersion: networking.k8s.io/v1",
        "kind: NetworkPolicy",
        "metadata: { name: netpol-open-internet, namespace: noname }",
        "spec:",
        "  podSelector: { matchLabels: { app: nango } }",
        "  policyTypes: [Egress]",
        "  egress:",
        "    - to:",
        "        - ipBlock:",
        "            cidr: 0.0.0.0/0",
        "      ports:",
        "        - { protocol: TCP, port: 443 }",
      ].join("\n"),
    ),
  );
  mustFail(result, "no-namespace-wide-allow");
  assert.match(textOf(result), /without except allows every address/);
});

test("fails when the browser's internet egress stops excluding the metadata endpoint", () => {
  const result = replaceIn(
    "deploy/base/network/40-browser.yaml",
    "              - 169.254.0.0/16\n",
    "",
  );
  mustFail(result, "ipblock-except");
  assert.match(textOf(result), /must exclude 169\.254\.0\.0\/16/);
});

test("fails when a rule names no ports", () => {
  const result = replaceIn(
    "deploy/base/network/20-client.yaml",
    "      ports:\n        - { protocol: TCP, port: 80 }",
    "      ports: []",
  );
  mustFail(result, "ports-required");
});

test("fails when a forbidden edge is granted (the browser reaching Postgres)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/40-browser.yaml";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n    - to:\n        - podSelector: { matchLabels: { app: postgres } }\n      ports:\n        - { protocol: TCP, port: 5432 }\n`,
    );
  });
  mustFail(result, "edge-forbidden");
  assert.match(textOf(result), /browser's egress grants postgres/);
});

test("fails when two policies own the same pod set in the same direction", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/98-second-owner.yaml",
      [
        "apiVersion: networking.k8s.io/v1",
        "kind: NetworkPolicy",
        "metadata: { name: netpol-postgres-again, namespace: noname }",
        "spec:",
        "  podSelector: { matchLabels: { app: postgres } }",
        "  policyTypes: [Ingress]",
        "  ingress:",
        "    - from:",
        "        - podSelector: { matchLabels: { app: api } }",
        "      ports:",
        "        - { protocol: TCP, port: 5432 }",
      ].join("\n"),
    ),
  );
  mustFail(result, "policy-single-owner");
});

test("fails when a new workload has no policy at all", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/app/orphan-deploy.yaml",
      [
        "apiVersion: apps/v1",
        "kind: Deployment",
        "metadata: { name: orphan, namespace: noname, labels: { app: orphan } }",
        "spec:",
        "  selector:",
        "    matchLabels: { app: orphan }",
        "  template:",
        "    metadata:",
        "      labels: { app: orphan }",
        "    spec:",
        "      containers:",
        "        - name: orphan",
        "          image: docker.io/library/busybox:1.36",
        "          resources:",
        "            requests: { cpu: 10m, memory: 16Mi }",
        "            limits: { memory: 64Mi }",
      ].join("\n"),
    ),
  );
  mustFail(result, "policy-coverage");
  assert.match(textOf(result), /Deployment\/orphan is selected by no NetworkPolicy/);
});

// ── autoscaling, disruption, resources, probes, persistence ──────────────────────────────────────────────────

test("fails when a Deployment and its HPA both own spec.replicas", () => {
  const result = replaceIn(
    "deploy/base/app/client.yaml",
    "  selector:\n    matchLabels: { app: client }",
    "  replicas: 1\n  selector:\n    matchLabels: { app: client }",
  );
  mustFail(result, "hpa-replicas-owned");
});

test("fails when an HPA has no cpu request to measure against", () => {
  const result = replaceIn(
    "deploy/base/app/client.yaml",
    "            requests: { cpu: 25m, memory: 64Mi }",
    "            requests: { memory: 64Mi }",
  );
  mustFail(result, "resources");
});

test("fails when a container has no memory limit", () => {
  const result = replaceIn(
    "deploy/base/jobs/retention-check.yaml",
    "              resources:\n                requests: { cpu: 100m, memory: 128Mi }\n                limits: { memory: 256Mi }",
    "              resources:\n                requests: { cpu: 100m, memory: 128Mi }",
  );
  mustFail(result, "resources");
  assert.match(
    textOf(result),
    /retention-check container retention-check is missing limits\.memory/,
  );
});

test("fails when the client's probes stop hitting `/`", () => {
  const result = replaceIn(
    "deploy/base/app/client.yaml",
    "          readinessProbe:\n            httpGet: { path: /, port: http }",
    "          readinessProbe:\n            httpGet: { path: /index.html, port: http }",
  );
  mustFail(result, "probe-client");
});

test("fails when the api loses its readiness probe path", () => {
  const result = replaceIn(
    "deploy/base/app/api.yaml",
    "            httpGet: { path: /ready, port: http }",
    "            httpGet: { path: /health, port: http }",
  );
  mustFail(result, "probe-api");
});

test("fails when s3rver's data directory is no longer on a PVC (replay data loss)", () => {
  const result = replaceIn(
    "deploy/base/infra/s3.yaml",
    "          volumeMounts:\n            # The image's own data directory. Mounting anywhere else persists nothing.\n            - { name: data, mountPath: /tmp/s3rver }\n",
    "",
  );
  mustFail(result, "s3-persistence");
  assert.match(textOf(result), /every restart deletes recorded replays/);
});

test("fails when s3 is allowed to roll instead of recreating (two writers, one directory)", () => {
  const result = replaceIn(
    "deploy/base/infra/s3.yaml",
    "    type: Recreate",
    "    type: RollingUpdate",
  );
  mustFail(result, "s3-persistence");
});

// ── wiring and parse strictness ─────────────────────────────────────────────────────────────────────────────

test("fails when a manifest exists but no kustomization applies it", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/97-orphan.yaml",
      [
        "apiVersion: networking.k8s.io/v1",
        "kind: NetworkPolicy",
        "metadata: { name: netpol-orphan, namespace: noname }",
        "spec:",
        "  podSelector: { matchLabels: { app: client } }",
        "  policyTypes: [Ingress]",
      ].join("\n"),
    ),
  );
  mustFail(result, "kustomization-coverage");
  assert.match(textOf(result), /97-orphan\.yaml is not referenced/);
});

test("fails when a namespaced object forgets its namespace", () => {
  const result = replaceIn("deploy/base/network/00-default-deny.yaml", "  namespace: noname\n", "");
  mustFail(result, "namespace");
});

test("refuses to guess at YAML it does not implement (anchors)", () => {
  const result = mutate((files) =>
    files.set(
      "deploy/base/network/96-anchor.yaml",
      "apiVersion: v1\nkind: ConfigMap\nmetadata: &anchor\n  name: x\n",
    ),
  );
  mustFail(result, "manifest-parse");
  assert.match(textOf(result), /anchors, aliases, tags and complex keys are not supported/);
});

// ── parser behaviour the rules depend on ────────────────────────────────────────────────────────────────────

test("parses block scalars, flow collections and quoted scalars", () => {
  const [document] = parseDocuments(
    [
      "metadata: { name: x, namespace: noname }",
      "spec:",
      "  command:",
      '    - "sh"',
      "    - -c",
      "    - |",
      "      set -e",
      "      echo '# not a comment'",
      "      aws --endpoint-url http://s3:9000 s3 ls",
      "  labels: { app: api }",
      "  list: [a, 1, true]",
    ].join("\n"),
    "fixture",
  );
  assert.deepEqual(document.data.metadata, { name: "x", namespace: "noname" });
  assert.equal(document.data.spec.command[0], "sh");
  assert.equal(document.data.spec.command[1], "-c");
  assert.match(document.data.spec.command[2], /echo '# not a comment'/);
  assert.match(document.data.spec.command[2], /http:\/\/s3:9000/);
  assert.deepEqual(document.data.spec.labels, { app: "api" });
  assert.deepEqual(document.data.spec.list, ["a", 1, true]);
});

test("parses every manifest in the tree without a parse error", () => {
  const result = validate(TREE);
  assert.ok(!rulesOf(result).includes("manifest-parse"), textOf(result));
});
