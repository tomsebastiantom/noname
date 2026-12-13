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
  assert.equal(result.stats.requiredEdges, 55);
  assert.ok(result.edges.includes("api -> postgres:5432"));
  assert.ok(result.edges.includes("ingress-controller -> client:80"));
  assert.ok(result.edges.includes("worker -> api:3000"), "the eval worker is an API client");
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

test("a ClickHouse backup CronJob running a real tool and destination satisfies the gate", () => {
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
        '              command: ["/bin/sh", "-c"]',
        '              args: ["clickhouse-backup create_remote --remote-path s3://noname-backups/clickhouse"]',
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

// ── round 2: egress, object store, client image, budget ────────────────────────────────────────────────────

test("fails when the API loses its internet egress (R2, email, webhooks, AI providers)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/31-api-egress.yaml";
    const content = files.get(file);
    const start = content.indexOf("    # ── the open internet");
    assert.ok(start > 0, "the internet rule must exist to be removed");
    files.set(file, content.slice(0, start));
  });
  mustFail(result, "edge-missing");
  assert.match(textOf(result), /api -> internet:443 is not granted/);
  assert.match(textOf(result), /ipBlock 0\.0\.0\.0\/0 except 10\.0\.0\.0\/8/);
});

test("fails when the internet rule stops excluding the metadata endpoint (the confused-deputy guard)", () => {
  const result = replaceIn(
    "deploy/base/network/31-api-egress.yaml",
    "              - 169.254.0.0/16\n",
    "",
  );
  mustFail(result, "ipblock-except");
  mustFail(result, "edge-missing");
  assert.match(textOf(result), /must exclude 169\.254\.0\.0\/16/);
});

test("fails when the object store has neither a mirror nor a decision", () => {
  const result = mutate((files) => {
    files.delete("deploy/base/backup/s3-mirror.yaml");
    files.set(
      "deploy/base/kustomization.yaml",
      files
        .get("deploy/base/kustomization.yaml")
        .replace("  - backup/s3-mirror.yaml\n", "")
        .replace(
          '  # Assets and replay chunks are not re-derivable either: the mirror is the difference between "a row points at a\n  # missing object" and a recoverable incident (DECISION-OBJECT-STORE.md states what it does not protect).\n',
          "",
        ),
    );
    files.delete("deploy/base/backup/DECISION-OBJECT-STORE.md");
  });
  mustFail(result, "object-store-undecided");
});

test("fails when the mirror's prune would silently no-op (the round-1 `s3 ls` bug)", () => {
  // The exact shape of the bug: parsing the human table (`PRE <stamp>/`, two fields) with `read -r _ _ name` yields an
  // empty name, the `*/` case never matches, and the prune looks like it ran. This fixture is the old script.
  const result = mutate((files) => {
    const file = "deploy/base/backup/postgres-backup.yaml";
    const content = files.get(file);
    const start = content.indexOf(
      '                  for prefix in $(aws --endpoint-url "$S3_ENDPOINT" s3api list-objects-v2',
    );
    assert.ok(start > 0, "the s3api prune must exist to be replaced");
    const end = content.indexOf("                  done", start) + "                  done".length;
    const broken = [
      '                  aws --endpoint-url "$S3_ENDPOINT" s3 ls "s3://$BACKUP_BUCKET/$BACKUP_PREFIX/" \\',
      "                    | while read -r _ _ name; do",
      '                        case "$name" in',
      '                          */) echo "prune $name" ;;',
      "                        esac",
      "                      done",
    ].join("\n");
    files.set(file, content.slice(0, start) + broken + content.slice(end));
  });
  mustFail(result, "backup-prune-parsing");
  assert.match(textOf(result), /use `s3api list-objects-v2 --query 'CommonPrefixes\[\]\.Prefix'`/);
});

test("fails when the restore runbook forgets to park the HPA", () => {
  const result = mutate((files) => {
    const file = "deploy/base/backup/RESTORE.md";
    const content = files.get(file);
    files.set(
      file,
      content.replace(/delete hpa api --ignore-not-found/g, "scale deploy/api --replicas=0"),
    );
  });
  mustFail(result, "restore-runbook");
  assert.match(textOf(result), /park the HPA/);
});

test("fails when the restore runbook skips the cold-cluster role password", () => {
  const result = mutate((files) => {
    const file = "deploy/base/backup/RESTORE.md";
    const content = files.get(file);
    files.set(file, content.replace(/ALTER ROLE/g, "ALTER SYSTEM"));
  });
  mustFail(result, "restore-runbook");
  assert.match(textOf(result), /role password/);
});

test("fails when the client image proxies to a Service that does not exist", () => {
  const result = mutate((files) => {
    const file = "deploy/client/nginx.conf";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n\n    location /api/ {\n        proxy_pass http://edge:8787;\n    }\n`,
    );
  });
  mustFail(result, "nginx-upstream");
  assert.match(textOf(result), /http:\/\/edge, which is not a Service/);
});

test("fails when the browser regains a TCP liveness probe", () => {
  const result = mutate((files) => {
    const file = "deploy/base/browser/deployment.yaml";
    const content = files.get(file);
    files.set(
      file,
      content.replace(
        "          readinessProbe:\n            tcpSocket: { port: cdp }",
        "          livenessProbe:\n            tcpSocket: { port: cdp }\n            periodSeconds: 15\n          readinessProbe:\n            tcpSocket: { port: cdp }",
      ),
    );
  });
  mustFail(result, "probe-browser-liveness");
});

test("fails when the api HPA ceiling exceeds the Postgres connection budget", () => {
  const result = mutate((files) => {
    const file = "deploy/base/autoscaling.yaml";
    const chunks = files.get(file).split("\n---\n");
    const apiIndex = chunks.findIndex(
      (chunk) => chunk.includes("kind: HorizontalPodAutoscaler") && chunk.includes("name: api"),
    );
    assert.ok(apiIndex >= 0, "the api HPA must exist");
    chunks[apiIndex] = chunks[apiIndex].replace(/maxReplicas:\s*\d+/, "maxReplicas: 40");
    files.set(file, chunks.join("\n---\n"));
  });
  mustFail(result, "db-connection-budget");
  assert.match(textOf(result), /raise max_connections/);
});

test("fails when the s3 image is a floating tag instead of a digest", () => {
  const result = replaceIn(
    "deploy/base/infra/s3.yaml",
    "          image: ghcr.io/clockwisesoftware/s3rver@sha256:51774e8e3bd4ebd04646f5ddfb6937c348ec3a5ae3af25e3fe0756c905dcca96\n          securityContext:\n            runAsNonRoot: true",
    "          image: ghcr.io/clockwisesoftware/s3rver:latest\n          securityContext:\n            runAsNonRoot: true",
  );
  mustFail(result, "s3-hardening");
});

test("fails when client has no disruption budget", () => {
  const result = withoutDocument(
    "deploy/base/disruption.yaml",
    (chunk) => chunk.includes("kind: PodDisruptionBudget") && chunk.includes("name: client"),
  );
  mustFail(result, "missing-pdb");
});

test("fails when the production overlay stops pinning the R2 endpoint", () => {
  const result = mutate((files) => {
    const file = "deploy/overlays/prod/kustomization.yaml";
    files.set(
      file,
      files
        .get(file)
        .replace(/https:\/\/R2_ACCOUNT_ID\.r2\.cloudflarestorage\.com/g, "http://s3:9000"),
    );
  });
  mustFail(result, "prod-overlay");
  assert.match(textOf(result), /does not pin the object-store endpoint to an R2 host/);
});

// ── standards review round 2: blind spots ───────────────────────────────────────────────────────────────────

test("every excluded range is required, not just the two obvious ones", () => {
  for (const range of ["172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "100.64.0.0/10"]) {
    const result = replaceIn(
      "deploy/base/network/40-browser.yaml",
      `              - ${range}\n`,
      "",
    );
    mustFail(result, "ipblock-except");
    assert.match(textOf(result), new RegExp(`must exclude ${range.replace(/[.:/]/g, "\\$&")}`));
  }
});

test("fails when the browser is given an ipBlock to the cluster network", () => {
  // The hole a podSelector-only check cannot see: `ipBlock: 10.43.0.0/16` reaches the service network without
  // naming a single Service, so it grants Postgres (and everything else) to tenant-controlled content.
  const result = mutate((files) => {
    const file = "deploy/base/network/40-browser.yaml";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n    - to:\n        - ipBlock:\n            cidr: 10.43.0.0/16\n      ports:\n        - { protocol: TCP, port: 5432 }\n`,
    );
  });
  mustFail(result, "edge-forbidden");
  assert.match(
    textOf(result),
    /ipBlock that admits private\/cluster addresses \(10\.43\.0\.0\/16\)/,
  );
  assert.match(textOf(result), /browser's egress has an ipBlock/);
});

test("fails when the browser is given a narrow public ipBlock instead of the internet", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/40-browser.yaml";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n    - to:\n        - ipBlock:\n            cidr: 203.0.113.0/24\n      ports:\n        - { protocol: TCP, port: 443 }\n`,
    );
  });
  mustFail(result, "browser-egress-ipblock");
});

test("fails when a ClickHouse backup CronJob does not back anything up", () => {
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
        "              image: docker.io/library/busybox:1.36",
        '              command: ["true"]',
        "              resources:",
        "                requests: { cpu: 10m, memory: 16Mi }",
        "                limits: { memory: 32Mi }",
      ].join("\n"),
    );
  });
  mustFail(result, "clickhouse-backup-method");
});

// ── round 3: the password step, browser internet, file hygiene ──────────────────────────────────────────────

test("fails when the browser's internet egress disappears (it renders tenant pages)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/40-browser.yaml";
    const content = files.get(file);
    const start = content.indexOf("  egress:");
    assert.ok(start > 0, "the browser must have an egress section to remove");
    files.set(file, content.slice(0, start));
  });
  mustFail(result, "edge-missing");
  assert.match(textOf(result), /browser -> internet:443 is not granted/);
  assert.match(textOf(result), /browser -> internet:80 is not granted/);
});

test("fails when the role-password step uses psql -c with a variable (it cannot interpolate)", () => {
  // The mechanism, not the token: `psql -c` sends its argument verbatim, so `:'pw'` reaches the server as text.
  const result = mutate((files) => {
    const file = "deploy/base/backup/RESTORE.md";
    const content = files.get(file);
    files.set(
      file,
      content.replace(
        "psql -d postgres -v ON_ERROR_STOP=1 <<'SQL'",
        'psql -d postgres -v pw="$PG_PW" -c "ALTER ROLE noname WITH PASSWORD \':\'pw\'"',
      ),
    );
  });
  mustFail(result, "restore-password-interpolation");
  assert.match(textOf(result), /psql never interpolates variables in -c/);
});

test("fails when the role-password step has no stdin form (secret in argv or no interpolation)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/backup/RESTORE.md";
    const content = files.get(file);
    const next = content.replace(/\\getenv pw PG_PW/, "-- no client-side interpolation");
    assert.notEqual(next, content, "the \\getenv line must exist for this test to mean anything");
    files.set(file, next);
  });
  mustFail(result, "restore-password-stdin");
  assert.match(textOf(result), /without a stdin form/);
});

test("fails on a UTF-8 BOM in a manifest or in a script this lane owns", () => {
  // The cited failure was a script (`node --check` rejects a BOM before `#!`), so the scan must cover `scripts/*.mjs`,
  // not just the manifests — that coverage is the reason this rule exists at all.
  const scriptResult = mutate((files) => {
    const file = "scripts/rancher.mjs";
    assert.ok(files.has(file), "loadTree must scan the lane's scripts");
    files.set(file, `\uFEFF${files.get(file)}`);
  });
  mustFail(scriptResult, "utf8-bom");
  assert.match(textOf(scriptResult), /scripts\/rancher\.mjs starts with a UTF-8 BOM/);
  const result = mutate((files) => {
    const file = "deploy/base/network/00-default-deny.yaml";
    files.set(file, `\uFEFF${files.get(file)}`);
  });
  mustFail(result, "utf8-bom");
  assert.match(textOf(result), /starts with a UTF-8 BOM/);
});

// ── the warm pool: KEDA ScaledObject, warm floor, queue trigger, PDB, reach ─────────────────────────────────

test("the warm pool is one KEDA ScaledObject and the laptop overlay stays KEDA-free", () => {
  const result = validate(TREE);
  assert.deepEqual(result.errors, [], textOf(result));
  assert.equal(result.stats.scaledObjects, 1, "one scaler, in the production overlay");
  assert.ok(
    result.edges.includes("keda-operator -> dragonfly:6379"),
    "the scaler's queue edge is derived and reported",
  );
  const local = TREE.get("deploy/overlays/local/kustomization.yaml");
  assert.ok(local, "the laptop overlay must exist");
  assert.ok(
    !local.includes("warm-pool.yaml"),
    "the laptop overlay must not require the ScaledObject CRD — KEDA is not installed there",
  );
  const prod = TREE.get("deploy/overlays/prod/kustomization.yaml");
  assert.ok(prod.includes("warm-pool.yaml"), "the production overlay applies the ScaledObject");
  assert.match(
    TREE.get("deploy/base/autoscaling.yaml"),
    /name: browser[\s\S]*?minReplicas: 1/,
    "base keeps the no-KEDA browser HPA fallback, or the laptop pool has no scaler at all",
  );
});

test("accepts a ScaledObject without any KEDA CRD in the tree (validation is offline)", () => {
  // The point: the validator never asks a cluster whether the CRD exists. `kubectl kustomize` parses the object and
  // `--dry-run=client --validate=false` needs no CRD either; only a real `kubectl apply` does, which is the operator's
  // step (deploy/README.md §6 step 0b). A tree that vendored the CRD would be a second, stale copy of KEDA's schema.
  const crds = [...TREE.entries()].filter(
    ([file, content]) =>
      file.startsWith("deploy/") && content.includes("kind: CustomResourceDefinition"),
  );
  assert.equal(crds.length, 0, "the deploy tree must not vendor the KEDA CRD");
  assert.ok(!rulesOf(validate(TREE)).includes("manifest-parse"));
});

test("fails when the warm pool has no ScaledObject at all", () => {
  const result = mutate((files) => files.delete("deploy/overlays/prod/warm-pool.yaml"));
  mustFail(result, "missing-scaledobject");
  assert.match(textOf(result), /warm pool's production scaler/);
});

test("fails when the production overlay keeps the browser HPA next to the ScaledObject", () => {
  const result = mutate((files) => {
    const file = "deploy/overlays/prod/kustomization.yaml";
    const content = files.get(file);
    const start = content.indexOf("  - patch: |-\n      apiVersion: autoscaling/v2");
    const marker = "$patch: delete";
    const end = content.indexOf(marker, start) + marker.length;
    assert.ok(start > 0 && end > marker.length, "the HPA deletion patch must exist to be removed");
    files.set(file, content.slice(0, start) + content.slice(end));
  });
  mustFail(result, "autoscaler-double-owner");
  assert.match(textOf(result), /two controllers/);
});

test("fails when the warm pool is allowed to scale to zero", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "  minReplicaCount: 1\n",
    "  minReplicaCount: 0\n",
  );
  mustFail(result, "scaledobject-warm-floor");
  assert.match(textOf(result), /scale-to-zero/);
});

test("fails when an idleReplicaCount empties the pool below its warm floor", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "  maxReplicaCount: 6\n",
    "  maxReplicaCount: 6\n  idleReplicaCount: 0\n",
  );
  mustFail(result, "scaledobject-warm-floor");
  assert.match(textOf(result), /idleReplicaCount/);
});

test("fails when the pool has no idle scale-down window (it would flap on every quiet poll)", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "          stabilizationWindowSeconds: 600\n",
    "          stabilizationWindowSeconds: 0\n",
  );
  mustFail(result, "scaledobject-idle-behaviour");
});

test("fails when the scaler watches the wrong BullMQ list", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    'listName: "bull:{eval-runs}:wait"',
    'listName: "bull:{eval-runs}:active"',
  );
  mustFail(result, "scaledobject-trigger");
  assert.match(textOf(result), /listName must be/);
});

test("fails when the eval queue is renamed in code (the scaler would watch a list nothing writes)", () => {
  const result = replaceIn(
    "packages/server/src/kernel/runtime/bullmq-queues.ts",
    'EVAL: "{eval-runs}"',
    'EVAL: "{eval-runs-v2}"',
  );
  mustFail(result, "scaledobject-trigger");
  assert.match(textOf(result), /eval-runs-v2/);
});

test("fails when the scaler points at the cache instance instead of the queue", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "address: dragonfly.noname.svc.cluster.local:6379",
    "address: dragonfly-cache.noname.svc.cluster.local:6379",
  );
  mustFail(result, "scaledobject-trigger");
  assert.match(textOf(result), /not the evictable cache/);
});

test("fails when the trigger embeds a literal Redis password", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    '        listLength: "1"\n',
    '        listLength: "1"\n        password: hunter2\n',
  );
  mustFail(result, "scaledobject-credentials");
});

test("fails when the scaler targets a Deployment that does not exist", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "    kind: Deployment\n    name: browser\n",
    "    kind: Deployment\n    name: chromium-pool\n",
  );
  mustFail(result, "scaledobject-target");
});

test("fails when the scaler's ceiling is not above its floor", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "  maxReplicaCount: 6\n",
    "  maxReplicaCount: 1\n",
  );
  mustFail(result, "scaledobject-bounds");
});

test("fails when the pool loses its disruption budget (a drain can take the whole pool)", () => {
  const result = withoutDocument(
    "deploy/base/disruption.yaml",
    (chunk) => chunk.includes("kind: PodDisruptionBudget") && chunk.includes("name: browser"),
  );
  mustFail(result, "missing-pdb");
  mustFail(result, "scaledobject-pdb");
});

test("fails when the pool's container has no memory limit (a BestEffort browser is evicted first)", () => {
  const result = replaceIn(
    "deploy/base/browser/deployment.yaml",
    '            limits: { cpu: "2", memory: 2Gi }\n',
    '            limits: { cpu: "2" }\n',
  );
  mustFail(result, "resources");
  mustFail(result, "scaledobject-resources");
});

test("fails when the browser Deployment declares spec.replicas while the scaler owns it", () => {
  const result = replaceIn(
    "deploy/base/browser/deployment.yaml",
    "  selector:\n    matchLabels: { app: browser }",
    "  replicas: 2\n  selector:\n    matchLabels: { app: browser }",
  );
  mustFail(result, "scaledobject-replicas-owned");
});

test("fails when the scaler cannot reach the queue (the pool freezes at its floor)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/50-infra-data.yaml";
    const content = files.get(file);
    const start = content.indexOf("        # The warm pool's scaler: KEDA's operator");
    assert.ok(start > 0, "the KEDA peer must exist to be removed");
    const end = content.indexOf("      ports:", start);
    files.set(file, content.slice(0, start) + content.slice(end));
  });
  mustFail(result, "scaler-network");
  assert.match(textOf(result), /never grows past its floor/);
});

test("fails when the scaler is given a path to the API", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/30-api-ingress.yaml";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n    - from:\n        - namespaceSelector:\n            matchLabels: { kubernetes.io/metadata.name: keda }\n          podSelector:\n            matchLabels: { app.kubernetes.io/name: keda-operator }\n      ports:\n        - { protocol: TCP, port: 3000 }\n`,
    );
  });
  mustFail(result, "scaler-network-forbidden");
  assert.match(textOf(result), /grants the `keda` namespace/);
});

test("fails when the keda namespace is granted without the operator's pod selector", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/50-infra-data.yaml";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n    - from:\n        - namespaceSelector:\n            matchLabels: { kubernetes.io/metadata.name: keda }\n      ports:\n        - { protocol: TCP, port: 6379 }\n`,
    );
  });
  mustFail(result, "scaler-network-forbidden");
});

test("fails when the ScaledObject exists but the production overlay does not apply it", () => {
  const result = mutate((files) => {
    const file = "deploy/overlays/prod/kustomization.yaml";
    const content = files.get(file);
    assert.ok(
      content.includes("  - warm-pool.yaml\n"),
      "the resource entry must exist to be removed",
    );
    files.set(file, content.replace("  - warm-pool.yaml\n", ""));
  });
  mustFail(result, "kustomization-coverage");
  assert.match(textOf(result), /ScaledObject nothing applies is a claim/);
});

test("fails when the eval queue literal cannot be read from its source (the check would compare a guess)", () => {
  // The fallback `{eval-runs}` is a guess. If the source file changes shape (a renamed key, an unquoted value), the
  // trigger check must fail rather than validate the manifest against a name nobody owns.
  const result = replaceIn(
    "packages/server/src/kernel/runtime/bullmq-queues.ts",
    'EVAL: "{eval-runs}"',
    'EVAL_RUNS: "{eval-runs}"',
  );
  mustFail(result, "scaledobject-queue-source");
  assert.match(textOf(result), /silently fell back/);
});

test("fails when a keda peer is written with namespaceSelector.matchExpressions", () => {
  // The same grant in the other YAML form: reading only `matchLabels` would let a keda door through, so the peer
  // resolution goes through the selector matcher (matchLabels and matchExpressions alike).
  const result = mutate((files) => {
    const file = "deploy/base/network/30-api-ingress.yaml";
    const content = files.get(file);
    files.set(
      file,
      `${content.trimEnd()}\n    - from:\n        - namespaceSelector:\n            matchExpressions:\n              - { key: kubernetes.io/metadata.name, operator: In, values: [keda] }\n          podSelector:\n            matchLabels: { app.kubernetes.io/name: keda-operator }\n      ports:\n        - { protocol: TCP, port: 3000 }\n`,
    );
  });
  mustFail(result, "scaler-network-forbidden");
});

test("accepts a `./`-prefixed overlay resource entry (same manifest, different spelling)", () => {
  const result = replaceIn(
    "deploy/overlays/prod/kustomization.yaml",
    "  - warm-pool.yaml\n",
    "  - ./warm-pool.yaml\n",
  );
  assert.ok(!rulesOf(result).includes("kustomization-coverage"), textOf(result));
  assert.deepEqual(result.errors, [], textOf(result));
});

test("fails when the HPA deletion patch names the wrong apiVersion", () => {
  // `$patch: delete` removes the object it *exactly* identifies. A patch against autoscaling/v1 does not delete the
  // autoscaling/v2 HPA, so the pair would coexist in the render — the validator must not trust the intent alone.
  const result = mutate((files) => {
    const file = "deploy/overlays/prod/kustomization.yaml";
    const content = files.get(file);
    const start = content.indexOf("      apiVersion: autoscaling/v2");
    assert.ok(start > 0, "the deletion patch must exist to be changed");
    files.set(
      file,
      `${content.slice(0, start)}      apiVersion: autoscaling/v1${content.slice(start + "      apiVersion: autoscaling/v2".length)}`,
    );
  });
  mustFail(result, "autoscaler-double-owner");
});

test("fails when the queue source is absent, so the scaler's queue identity is unverifiable", () => {
  // The fallback `{eval-runs}` is a guess. A docs-only tree has no ScaledObject and no need for the file; a tree with
  // a ScaledObject must be able to read the queue name, or the gate is comparing the manifest to a guess.
  const result = mutate((files) =>
    files.delete("packages/server/src/kernel/runtime/bullmq-queues.ts"),
  );
  mustFail(result, "scaledobject-trigger-unverifiable");
  assert.match(textOf(result), /cannot be verified/);
});

test("fails when no Deployment wires the pool (the scaler would grow a pool nothing uses)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/app/api.yaml";
    const content = files.get(file);
    const line = '            - { name: EVAL_CDP_ENDPOINT, value: "ws://browser:3000/" }\n';
    assert.ok(content.includes(line), "the consumer env must exist to be removed");
    files.set(file, content.replace(line, ""));
  });
  mustFail(result, "scaledobject-consumer");
  assert.match(
    textOf(result),
    /no Deployment that runs background workers \(RUN_WORKERS=true\) sets a literal `env` value for Service\/browser:3000/,
  );
});

test("fails when only the api (RUN_WORKERS=false) carries the pool endpoint", () => {
  // An endpoint on a process that never drains `{eval-runs}` is not a consumer: it would create no eval job.
  const result = mutate((files) => {
    const file = "deploy/base/app/api.yaml";
    let content = files.get(file);
    const workerLine = '            - { name: EVAL_CDP_ENDPOINT, value: "ws://browser:3000/" }\n';
    assert.ok(content.includes(workerLine), "the worker env must exist to be moved");
    content = content.replace(workerLine, "");
    const apiFlag = '            - { name: RUN_WORKERS, value: "false" }\n';
    assert.ok(content.includes(apiFlag), "the api RUN_WORKERS flag must exist");
    files.set(
      file,
      content.replace(
        apiFlag,
        `${apiFlag}            - { name: EVAL_CDP_ENDPOINT, value: "ws://browser:3000/" }\n`,
      ),
    );
  });
  mustFail(result, "scaledobject-consumer");
});

test("fails when the pool has no Service (the consumer's endpoint would not resolve)", () => {
  const result = withoutDocument(
    "deploy/base/browser/deployment.yaml",
    (chunk) => chunk.includes("kind: Service") && chunk.includes("name: browser"),
  );
  mustFail(result, "scaledobject-consumer");
  assert.match(textOf(result), /no Service\/browser/);
});

test("fails when the scaler's floor/ceiling/windows drift from the fallback HPA", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "  maxReplicaCount: 6\n",
    "  maxReplicaCount: 5\n",
  );
  mustFail(result, "scaledobject-parity");
  assert.match(textOf(result), /same policy on a different metric/);
});

test("fails when the scaler polls too slowly to react to a queued sweep", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "  pollingInterval: 15\n",
    "  pollingInterval: 3600\n",
  );
  mustFail(result, "scaledobject-bounds");
  assert.match(textOf(result), /pollingInterval/);
});

test("fails when the scaler watches the paused list instead of the waiting list", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    'listName: "bull:{eval-runs}:wait"',
    'listName: "bull:{eval-runs}:paused"',
  );
  mustFail(result, "scaledobject-trigger");
  assert.match(textOf(result), /paused/);
  assert.match(textOf(result), /delayed/);
});

test("accepts an explicit metrics-apiserver peer with the queue-port-only shape", () => {
  // At KEDA 2.17 the scaler runs in the operator; the adapter identity is allowed as an explicit second principal
  // so a version whose split differs does not require loosening the rule.
  const result = replaceIn(
    "deploy/base/network/50-infra-data.yaml",
    "app.kubernetes.io/name: keda-operator",
    "app.kubernetes.io/name: keda-operator-metrics-apiserver",
  );
  assert.deepEqual(result.errors, [], textOf(result));
});

test("fails when the worker's API edge loses its ingress side (the eval job calls the API)", () => {
  const result = mutate((files) => {
    const file = "deploy/base/network/30-api-ingress.yaml";
    const content = files.get(file);
    const start = content.indexOf("    - from:\n        # The eval worker calls the API");
    assert.ok(start > 0, "the worker peer must exist to be removed");
    files.set(file, content.slice(0, start));
  });
  mustFail(result, "edge-missing");
  assert.match(textOf(result), /worker -> api:3000 is not granted by api's ingress/);
});

test("accepts the FQDN form of the pool endpoint (the ScaledObject uses the same form for the queue)", () => {
  const result = replaceIn(
    "deploy/base/app/api.yaml",
    'value: "ws://browser:3000/"',
    'value: "ws://browser.noname.svc.cluster.local:3000/"',
  );
  assert.ok(!rulesOf(result).includes("scaledobject-consumer"), textOf(result));
  assert.deepEqual(result.errors, [], textOf(result));
});

test("fails when the endpoint names a different host", () => {
  const result = replaceIn(
    "deploy/base/app/api.yaml",
    'value: "ws://browser:3000/"',
    'value: "ws://browser-cache:3000/"',
  );
  mustFail(result, "scaledobject-consumer");
});

test("fails when no Deployment declares RUN_WORKERS=true (no queue drainer to wire)", () => {
  const result = replaceIn(
    "deploy/base/app/api.yaml",
    '            - { name: RUN_WORKERS, value: "true" }\n',
    '            - { name: RUN_WORKERS, value: "false" }\n',
  );
  mustFail(result, "worker-role");
  mustFail(result, "scaledobject-consumer");
  assert.match(textOf(result), /no queue drainer/);
});

test("fails when listLength is zero (jobs-per-replica would divide by zero and pin the floor)", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    '        listLength: "1"\n',
    '        listLength: "0"\n',
  );
  mustFail(result, "scaledobject-trigger");
  assert.match(textOf(result), /listLength/);
});

test("fails when the trigger uses a non-BullMQ key prefix", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    'listName: "bull:{eval-runs}:wait"',
    'listName: "jobs:{eval-runs}:wait"',
  );
  mustFail(result, "scaledobject-trigger");
  assert.match(textOf(result), /BullMQ default prefix/);
});

test("fails when the mirrored scale-up policy drifts from the fallback HPA", () => {
  const result = replaceIn(
    "deploy/overlays/prod/warm-pool.yaml",
    "            - { type: Pods, value: 2, periodSeconds: 60 }",
    "            - { type: Pods, value: 3, periodSeconds: 60 }",
  );
  mustFail(result, "scaledobject-parity");
  assert.match(textOf(result), /scaleUp\.policies/);
});

test("fails when the queue allows the keda namespace but no ScaledObject exists", () => {
  const result = mutate((files) => {
    files.delete("deploy/overlays/prod/warm-pool.yaml");
    const file = "deploy/overlays/prod/kustomization.yaml";
    files.set(file, files.get(file).replace("  - warm-pool.yaml\n", ""));
  });
  mustFail(result, "missing-scaledobject");
  mustFail(result, "scaler-network-orphan");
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

// -- the environment contract -------------------------------------------------------------------------------------
// Two properties: an environment is chosen by the overlay, and production names a source for every value the server
// refuses to start without. Each negative case below breaks exactly one property and asserts the named rule fires.

test("env-in-base: a base manifest may not choose the environment", () => {
  const result = replaceIn(
    "deploy/base/app/api.yaml",
    '- { name: RUN_WORKERS, value: "false" }',
    '- { name: RUN_WORKERS, value: "false" }\n            - { name: NODE_ENV, value: development }',
  );

  assert.ok(rulesOf(result).includes("env-in-base"), textOf(result));
  assert.match(textOf(result), /overlay fact/);
});

test("prod-env-contract: the production overlay must say production", () => {
  const result = mutate((files) => {
    const file = "deploy/overlays/prod/kustomization.yaml";
    const content = files.get(file);
    assert.ok(content, `${file} must exist in the tree`);
    files.set(file, content.replaceAll("value: production", "value: development"));
  });

  assert.ok(rulesOf(result).includes("prod-env-contract"), textOf(result));
  assert.match(textOf(result), /NODE_ENV=production/);
});

test("prod-env-contract: every required key must have a source there, named", () => {
  const result = replaceIn(
    "deploy/overlays/prod/kustomization.yaml",
    "key: SIGNUP_HASH_PEPPER",
    "key: SOMETHING_ELSE",
  );

  assert.ok(rulesOf(result).includes("prod-env-contract"), textOf(result));
  assert.match(textOf(result), /SIGNUP_HASH_PEPPER/);
  assert.match(textOf(result), /config|noname-env|source/);
});
