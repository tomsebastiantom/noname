#!/usr/bin/env node
/**
 * Debian k3s infrastructure helper.
 *
 * The infrastructure (Postgres, Redis, ClickHouse, Zitadel, Keto, Vault, S3, Nango, Jaeger) lives on the LAN k3s
 * host; the API, edge worker and client stay on the developer laptop. This script is the remote counterpart to
 * `scripts/rancher.mjs` (which remains the local Rancher fallback):
 *
 *   node scripts/remote-infra.mjs status [--brief]
 *   node scripts/remote-infra.mjs env <host>
 *   node scripts/remote-infra.mjs up
 *   node scripts/remote-infra.mjs migrate
 *   node scripts/remote-infra.mjs sync-edge
 *   node scripts/remote-infra.mjs nango-init
 *   node scripts/remote-infra.mjs wait [--timeout=seconds] [--no-stack]
 *
 * `env` rewrites the infra URLs in the root `.env`; `up` applies the new remote overlay to the remote cluster, parks
 * the host-run app deployments and exposes Zitadel on the LAN as a NodePort. `sync-edge` copies the Zitadel settings
 * into the worker's existing gitignored `.dev.vars`. Identity bootstrap is deliberate (it mints IDs and invalidates
 * tokens): see docs/2026-12-17/REMOTE-K3S-INFRA.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequestModule } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".env");
const DEV_VARS_FILE = join(ROOT, "packages", "workers", ".dev.vars");
const IS_WIN = process.platform === "win32";
const NS = "noname";
const ZITADEL_NODE_PORT = 30080;
const EDGE_ENV_VARS = [
  "ZITADEL_ISSUER",
  "ZITADEL_CLIENT_ID",
  "ZITADEL_PROJECT_ID",
  "ZITADEL_PLATFORM_PROJECT_ID",
];

loadEnv({ path: ENV_FILE });

const KUBECONFIG =
  process.env.REMOTE_INFRA_KUBECONFIG?.trim() || join(homedir(), ".kube", "noname-infra.yaml");

/**
 * Services are probed from the root `.env`, so `status` also works if the fallback Rancher env is configured.
 * Nango is optional because it only backs the integrations surface; the rest are needed by the core dev loop.
 */
const services = [
  { name: "postgres", key: "DATABASE_URL", type: "tcp", required: true },
  { name: "redis", key: "REDIS_URL", type: "tcp", required: true },
  { name: "cache redis", key: "CACHE_REDIS_URL", type: "tcp", required: true },
  { name: "clickhouse", key: "CLICKHOUSE_URL", type: "http", path: "/ping", required: true },
  {
    name: "zitadel",
    key: "ZITADEL_ISSUER",
    type: "http",
    path: "/.well-known/openid-configuration",
    required: true,
  },
  { name: "keto read", key: "KETO_READ_URL", type: "http", path: "/", required: true },
  { name: "keto write", key: "KETO_WRITE_URL", type: "http", path: "/", required: true },
  { name: "vault", key: "VAULT_ADDR", type: "http", path: "/v1/sys/health", required: true },
  { name: "s3", key: "R2_ENDPOINT", type: "http", path: "/", required: true },
  { name: "nango", key: "NANGO_HOST", type: "http", path: "/health", required: false },
  { name: "jaeger", key: "JAEGER_QUERY_URL", type: "http", path: "/", required: false },
  { name: "otlp", key: "OTEL_EXPORTER_OTLP_ENDPOINT", type: "tcp", required: false },
];

function run(cmd, args, opts = {}) {
  // bun run is a .cmd shim on Windows; kubectl is an .exe. Invoke cmd.exe explicitly instead of shell:true.
  const viaShell = IS_WIN && cmd === "bun";
  const result = spawnSync(
    viaShell ? (process.env.ComSpec ?? "cmd.exe") : cmd,
    viaShell ? ["/d", "/s", "/c", ...["bun", ...args]] : args,
    { cwd: ROOT, encoding: "utf8", ...opts },
  );
  if (result.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed: ${(
        result.error?.message ||
        result.stderr ||
        result.stdout ||
        `exit ${result.status ?? "unknown"}`
      ).trim()}`,
    );
  }
  return (result.stdout || "").trim();
}

function kubectl(args, opts = {}) {
  if (!existsSync(KUBECONFIG)) {
    throw new Error(
      `remote kubeconfig not found at ${KUBECONFIG} â€” copy it from the k3s host (see docs/2026-12-17/REMOTE-K3S-INFRA.md)`,
    );
  }
  return run("kubectl", ["--kubeconfig", KUBECONFIG, ...args], opts);
}

function parseHost(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.hostname || null;
  } catch {
    return null;
  }
}

function configuredHost() {
  const explicit = process.env.REMOTE_INFRA_HOST?.trim();
  if (explicit) return explicit;
  return (
    parseHost(process.env.DATABASE_URL) ||
    parseHost(process.env.ZITADEL_ISSUER) ||
    parseHost(process.env.CLICKHOUSE_URL)
  );
}

function upsertFileVar(file, key, value) {
  const content = existsSync(file) ? readFileSync(file, "utf8") : "";
  const pattern = new RegExp(`^${key}=.*$`, "m");
  const next = pattern.test(content)
    ? content.replace(pattern, `${key}=${value}`)
    : `${content.trimEnd()}\n${key}=${value}\n`;
  writeFileSync(file, next);
}

function upsertEnv(key, value) {
  upsertFileVar(ENV_FILE, key, value);
}

function rewriteUrl(key, host, port, path) {
  const current = process.env[key]?.trim();
  if (!current) return;
  const url = new URL(current);
  url.hostname = host;
  url.port = String(port);
  if (path !== undefined) url.pathname = path;
  upsertEnv(key, url.toString());
}

function parseArgs() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "status";
  const flags = new Set(args.filter((arg) => arg.startsWith("--")));
  const positional = args.slice(1).filter((arg) => !arg.startsWith("--"));
  return { command, flags, positional };
}

/**
 * Wrangler resolves `.dev.vars` over the `[vars]` in wrangler.toml. Use that existing dev-only mechanism so the
 * tracked worker config and `scripts/dev.mjs` stay untouched; only the local, gitignored env file switches cluster.
 */
function syncEdgeVars() {
  const missing = [];
  for (const name of EDGE_ENV_VARS) {
    const value = process.env[name]?.trim();
    if (!value) {
      missing.push(name);
      continue;
    }
    upsertFileVar(DEV_VARS_FILE, name, value);
  }
  if (missing.length > 0) {
    console.warn(
      `worker .dev.vars missing ${missing.join(", ")} â€” run bun run init:zitadel, then rerun sync-edge`,
    );
    return;
  }
  console.log("worker .dev.vars: Zitadel settings copied from .env");
}

function laptopAddressFor(host) {
  const override = process.env.REMOTE_INFRA_LAPTOP_IP?.trim();
  if (override) return override;
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal);
  const subnet = /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ? `${host.split(".").slice(0, 3).join(".")}.`
    : null;
  const match = subnet ? addresses.find((entry) => entry?.address.startsWith(subnet)) : undefined;
  const fallback = addresses.find((entry) => entry?.address.startsWith("192.168."));
  if (!match && !fallback) {
    throw new Error(
      "cannot determine this laptop's LAN IPv4 reachable from Nango â€” set REMOTE_INFRA_LAPTOP_IP",
    );
  }
  return (match ?? fallback).address;
}

function nangoInit() {
  const host = configuredHost();
  if (!host || host === "localhost" || host === "127.0.0.1") {
    throw new Error("remote infra host is not configured â€” run bun run infra env <host> first");
  }
  const callbackHost = laptopAddressFor(host);
  const apiPort = process.env.PORT?.trim() || "3100";
  const callbackBase = `http://${callbackHost}:${apiPort}`;
  const psqlExec = `kubectl --kubeconfig "${KUBECONFIG}" -n ${NS} exec deploy/postgres -- psql -U noname`;
  console.log(`Nango provider webhook will be ${callbackBase}/api/integrations/nango/incoming`);
  run("bun", ["init:nango"], {
    env: {
      ...process.env,
      NANGO_PSQL_EXEC: psqlExec,
      NANGO_WEBHOOK_BASE_URL: callbackBase,
    },
  });
  console.log(
    "Nango initialized. Restart the local stack (bun run env restart --owner <agent> --run <run>) so the API loads the new NANGO_* env values.",
  );
}

function probeTcp(url, timeoutMs = 1800) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ up: false, detail: "invalid URL" });
      return;
    }
    const socket = connect({ host: parsed.hostname, port: Number(parsed.port) || 5432 }, () => {
      socket.destroy();
      resolve({ up: true, detail: `tcp ${parsed.hostname}:${parsed.port}` });
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      resolve({ up: false, detail: "timeout" });
    });
    socket.on("error", (error) => resolve({ up: false, detail: error.code || error.message }));
  });
}

function probeHttp(base, path, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(path, base.endsWith("/") ? base : `${base}/`);
    } catch {
      resolve({ up: false, detail: "invalid URL" });
      return;
    }
    const transport = parsed.protocol === "https:" ? httpsRequest : httpRequestModule;
    const request = transport(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: parsed.pathname + parsed.search,
        timeout: timeoutMs,
      },
      (response) => {
        response.resume();
        resolve({
          up: (response.statusCode ?? 0) < 500,
          detail: `HTTP ${response.statusCode ?? 0}`,
        });
      },
    );
    request.on("timeout", () => {
      request.destroy();
      resolve({ up: false, detail: "timeout" });
    });
    request.on("error", (error) => resolve({ up: false, detail: error.code || error.message }));
    request.end();
  });
}

async function checkServices() {
  return Promise.all(
    services.map(async (service) => {
      const value = process.env[service.key]?.trim();
      if (!value) return { ...service, up: false, detail: `${service.key} not set` };
      const result =
        service.type === "tcp"
          ? await probeTcp(value)
          : await probeHttp(value, service.path ?? "/");
      return { ...service, ...result };
    }),
  );
}

function kubeSummary(timeoutMs = 0) {
  if (!existsSync(KUBECONFIG)) return null;
  try {
    const opts = timeoutMs > 0 ? { timeout: timeoutMs } : {};
    const nodes = kubectl(["get", "nodes", "--no-headers"], opts);
    const pods = kubectl(["-n", NS, "get", "pods", "--no-headers"], opts);
    const unready = pods
      .split(/\r?\n/)
      .filter(Boolean)
      .filter((line) => {
        const columns = line.trim().split(/\s+/);
        const status = columns[2];
        if (status === "Completed" || status === "Succeeded") return false;
        const [have, want] = (columns[1] ?? "0/0").split("/").map(Number);
        return status !== "Running" || have !== want;
      });
    return { nodes, unready };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function clusterNodeReady(kube) {
  if (!kube || kube.error || !kube.nodes) return false;
  return kube.nodes.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[1] === "Ready");
}

function podNames(lines, limit = 4) {
  const names = lines.map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
  if (names.length <= limit) return names.join(", ");
  return `${names.slice(0, limit).join(", ")} +${names.length - limit} more`;
}

async function localStackReady() {
  const apiPort = process.env.PORT?.trim() || "3100";
  const checks = await Promise.all([
    probeHttp(`http://127.0.0.1:${apiPort}`, "/health"),
    probeHttp("http://127.0.0.1:8787", "/health"),
    probeHttp("http://127.0.0.1:5173", "/"),
  ]);
  return checks.every((check) => check.up);
}

async function localStackPortsOpen() {
  const apiPort = process.env.PORT?.trim() || "3100";
  const results = await Promise.all(
    [apiPort, "8787", "5173"].map((port) => probeTcp(`http://127.0.0.1:${port}`, 800)),
  );
  return results.some((result) => result.up);
}

function startDevStack() {
  const owner = process.env.NONAME_OWNER?.trim();
  const run = process.env.NONAME_RUN_ID?.trim();
  if (!owner || !run) {
    throw new Error(
      "infra wait cannot start the stack without an explicit owner/run; set NONAME_OWNER and NONAME_RUN_ID " +
        "and start the lead service first (bun run lead start; the service owns both host leases), then request stack work via bun run lead request",
    );
  }
  const bun = process.versions.bun ? process.execPath : "bun";
  const checked = spawnSync(
    bun,
    ["run", "env", "lease", "check", "both", "--owner", owner, "--run", run],
    { cwd: ROOT, stdio: "inherit" },
  );
  if (checked.error) throw checked.error;
  if (checked.status !== 0) {
    throw new Error(
      "infra wait refuses to start the stack because the host leases are not held by " +
        `${owner}/${run}; acquire them or hand them off explicitly`,
    );
  }
  const result = spawnSync(bun, ["run", "env", "start", "--owner", owner, "--run", run], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`bun run env start exited with ${result.status ?? "no status"}`);
  }
}

async function waitForInfrastructure({ timeoutSeconds, startStack }) {
  if (!existsSync(KUBECONFIG)) {
    throw new Error(
      `remote kubeconfig not found at ${KUBECONFIG} â€” see docs/2026-12-17/REMOTE-K3S-INFRA.md`,
    );
  }
  const startedAt = Date.now();
  console.log(
    `Waiting for connection to come back â€” polling until the Debian k3s host, node, all 12 services and all noname pods are ready (timeout ${timeoutSeconds}s). Do not start Rancher Desktop; it is fallback only.`,
  );
  let lastLine = "";
  let lastPrintedAt = 0;
  for (;;) {
    const [results, kube] = await Promise.all([
      checkServices(),
      Promise.resolve(kubeSummary(8000)),
    ]);
    const failed = results.filter((result) => !result.up);
    const nodeReady = clusterNodeReady(kube);
    const unready = kube && !kube.error ? kube.unready : null;
    const podsReady = Boolean(kube && !kube.error && unready && unready.length === 0);
    const elapsed = Math.round((Date.now() - startedAt) / 1000);

    if (failed.length === 0 && nodeReady && podsReady) {
      console.log(`Remote infrastructure is ready after ${elapsed}s.`);
      await status();
      if (startStack) {
        if (await localStackReady()) {
          console.log("Local stack is already running; leaving it alone.");
        } else if (await localStackPortsOpen()) {
          console.log(
            "Local app ports are occupied but the local stack is not fully healthy; not starting another stack. Run `bun run env start` (or `bun run dev:stack`) to repair it.",
          );
        } else {
          console.log("Starting the local stack with bun run env start...");
          startDevStack();
        }
      } else {
        console.log(
          "Local app processes are not managed here. Use `bun run env start` if they are not running.",
        );
      }
      return;
    }

    const parts = [];
    if (!kube) parts.push("kubernetes unreachable");
    else if (kube.error) parts.push(`kubernetes unreachable: ${kube.error.split(/\r?\n/)[0]}`);
    else {
      parts.push(`node ${nodeReady ? "Ready" : "not Ready"}`);
      parts.push(
        unready && unready.length > 0
          ? `${unready.length} pod(s) not Ready: ${podNames(unready)}`
          : "pods Ready",
      );
    }
    if (failed.length > 0) {
      parts.push(`services DOWN: ${failed.map((result) => result.name).join(", ")}`);
    }
    const line = `still waiting (${elapsed}s): ${parts.join("; ")}`;
    if (line !== lastLine || Date.now() - lastPrintedAt >= 30_000) {
      console.log(line);
      lastLine = line;
      lastPrintedAt = Date.now();
    }
    if (Date.now() - startedAt >= timeoutSeconds * 1000) {
      console.error(
        `Timed out after ${timeoutSeconds}s â€” remote infrastructure is not fully ready.`,
      );
      await status();
      process.exitCode = 1;
      return;
    }
    await delay(5000);
  }
}

async function status({ brief = false } = {}) {
  const results = await checkServices();
  const failed = results.filter((result) => !result.up && (!brief || result.required));
  if (!brief) {
    console.log(`infra host: ${configuredHost() ?? "(not configured)"}`);
    for (const result of results) {
      const state = result.up ? "reachable" : "DOWN";
      console.log(`${result.name.padEnd(13)} ${state.padEnd(9)} ${result.detail} (${result.key})`);
    }
    const kube = kubeSummary();
    if (kube) {
      console.log("\nkubernetes:");
      if (kube.error) console.log(kube.error);
      else {
        if (kube.nodes) console.log(kube.nodes);
        if (kube.unready.length > 0) {
          console.log("not-ready pods:");
          for (const pod of kube.unready) console.log(pod);
        } else if (kube.nodes) {
          console.log("all noname pods Ready");
        }
      }
    }
  } else {
    for (const result of failed) {
      console.error(`infra: ${result.name} DOWN (${result.detail})`);
    }
  }
  if (failed.length > 0) {
    if (!brief) {
      console.log(
        "\ninfra is not fully reachable. If the Debian k3s host is the target, wake it and rerun `bun run infra status`; do not start local Rancher by default.",
      );
    }
    process.exitCode = 1;
  }
}

function rewriteEnv(host) {
  if (!/^[A-Za-z0-9.-]+$/.test(host)) {
    throw new Error("host must be an IP address or hostname (without scheme or path)");
  }
  if (host === "localhost" || host === "127.0.0.1") {
    throw new Error(
      "use `bun run rancher env` for local Rancher; this command targets the remote k3s host",
    );
  }
  const urls = [
    ["DATABASE_URL", 30432],
    ["REDIS_URL", 30379],
    ["CACHE_REDIS_URL", 30380],
    ["CLICKHOUSE_URL", 30123],
    ["KETO_READ_URL", 30466],
    ["KETO_WRITE_URL", 30467],
    ["VAULT_ADDR", 30200],
    ["R2_ENDPOINT", 30900],
    ["ASSET_PUBLIC_BASE_URL", 30900],
    ["NANGO_HOST", 30003],
    ["JAEGER_QUERY_URL", 30686],
    ["JAEGER_UI_URL", 30686],
    ["OTEL_EXPORTER_OTLP_ENDPOINT", 30431],
  ];
  for (const [key, port] of urls) rewriteUrl(key, host, port);
  upsertEnv("ZITADEL_ISSUER", `http://${host}:${ZITADEL_NODE_PORT}`);
  process.env.ZITADEL_ISSUER = `http://${host}:${ZITADEL_NODE_PORT}`;
  upsertEnv("REMOTE_INFRA_HOST", host);
  // The seed creates this account when the issuer-domain first-instance admin (which may be an IP address on a LAN
  // cluster and therefore fails the login route's email validation) differs.
  upsertEnv("ZITADEL_DEMO_ADMIN_EMAIL", "admin@zitadel.localhost");
  syncEdgeVars();
  console.log(
    `.env now targets ${host}. Restart the local stack with bun run env restart --owner <agent> --run <run>.`,
  );
}

function scaleAppsToZero() {
  kubectl(["-n", NS, "delete", "hpa", "--all", "--ignore-not-found"]);
  kubectl(["-n", NS, "scale", "deploy", "api", "worker", "client", "browser", "--replicas=0"]);
}

async function up() {
  const host = configuredHost();
  if (!host || host === "localhost" || host === "127.0.0.1") {
    throw new Error(
      "remote infra host is not configured â€” run `bun run infra env <host>` before `bun run infra up`",
    );
  }
  if (parseHost(process.env.DATABASE_URL) !== host) {
    throw new Error(
      `DATABASE_URL targets ${parseHost(process.env.DATABASE_URL) ?? "(none)"} but REMOTE_INFRA_HOST is ${host}; run \`bun run infra env ${host}\` first`,
    );
  }

  kubectl(["get", "nodes"]);
  // Job pod templates are immutable; delete the one-shot Jobs before re-applying, like the Rancher helper.
  scaleAppsToZero();
  kubectl(["-n", NS, "delete", "job", "--all", "--ignore-not-found"]);
  kubectl(["apply", "-k", "deploy/remote"]);
  scaleAppsToZero();
  // These Jobs use host-only `localhost/noname-*` images. Schema work is run from this laptop below.
  kubectl(["-n", NS, "delete", "job", "migrate", "clickhouse-migrate", "--ignore-not-found"]);
  kubectl(["-n", NS, "delete", "cronjob", "retention-check", "--ignore-not-found"]);

  // Zitadel must advertise the LAN host when the browser and API are on another laptop.
  kubectl([
    "-n",
    NS,
    "set",
    "env",
    "deployment/zitadel",
    `ZITADEL_EXTERNALDOMAIN=${host}`,
    `ZITADEL_EXTERNALPORT=${ZITADEL_NODE_PORT}`,
  ]);
  const patch = JSON.stringify({
    spec: {
      type: "NodePort",
      ports: [{ name: "http", port: 8080, targetPort: "http", nodePort: ZITADEL_NODE_PORT }],
    },
  });
  kubectl(["-n", NS, "patch", "svc", "zitadel", "--type=merge", "-p", patch]);

  kubectl(["-n", NS, "rollout", "status", "deploy/postgres", "--timeout=180s"]);
  kubectl(["-n", NS, "rollout", "status", "deploy/clickhouse", "--timeout=180s"]);
  migrate();
  // Zitadel must be ready before identity bootstrap; Nango's first records migration on this host took minutes, so it
  // is left to continue and reported by `bun run infra status` rather than blocking the whole convergence.
  kubectl(["-n", NS, "rollout", "status", "deploy/zitadel", "--timeout=300s"]);
  await status();
}

function migrate() {
  run("bun", ["--filter", "@noname/server", "db:migrate"]);
  run("bun", ["clickhouse:migrate"]);
}

const { command, flags, positional } = parseArgs();
try {
  if (command === "status") await status({ brief: flags.has("--brief") });
  else if (command === "wait") {
    const timeoutFlag = [...flags].find((flag) => flag.startsWith("--timeout="));
    const timeoutRaw =
      timeoutFlag?.slice("--timeout=".length) ??
      process.env.REMOTE_INFRA_WAIT_TIMEOUT_SECONDS ??
      "900";
    const timeoutSeconds = Number(timeoutRaw);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
      throw new Error("--timeout must be a positive number of seconds");
    }
    await waitForInfrastructure({
      timeoutSeconds,
      startStack: !flags.has("--no-stack"),
    });
  } else if (command === "env") {
    const host = positional[0] || process.env.REMOTE_INFRA_HOST?.trim();
    if (!host) throw new Error("usage: bun run infra env <host>");
    rewriteEnv(host);
  } else if (command === "up") await up();
  else if (command === "migrate") migrate();
  else if (command === "sync-edge") syncEdgeVars();
  else if (command === "nango-init") nangoInit();
  else {
    console.error(
      "usage: bun run infra status [--brief] | wait [--timeout=seconds] [--no-stack] | env <host> | up | migrate | sync-edge | nango-init",
    );
    process.exit(2);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
