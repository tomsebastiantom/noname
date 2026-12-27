#!/usr/bin/env node
/**
 * Rancher Desktop local stack helper.
 *
 * Ports are NOT owned by this script. The cluster owns them: the infra services are **NodePorts**
 * (the Service patches in `deploy/overlays/local/kustomization.yaml`, re-created by the Rancher guest agent on every
 * start) and ZITADEL is the one `rdctl` port-forward (its `EXTERNALPORT` is baked into every token's `iss`, so it
 * cannot move).
 *
 *   node scripts/rancher.mjs up         apply infra overlay, park autoscalers, scale app deployments to 0, migrate
 *   node scripts/rancher.mjs status     cluster + reachability, read-only
 *   node scripts/rancher.mjs autoscale  re-apply the autoscalers `up` parked (app deployments return to their floors)
 *   node scripts/rancher.mjs env        rewrite .env to the fixed local ports
 *
 * The local ports, exactly as `SERVICES` below probes them (NodePorts unless noted):
 *
 *   postgres  -> 30432      keto read  -> 30466
 *   dragonfly -> 30379      keto write -> 30467
 *   clickhouse-> 30123      zitadel    -> 8080   (rdctl port-forward, not a NodePort)
 *   vault     -> 30200      s3         -> 30900
 *
 * **s3 is 30900 and only 30900.** `svc/s3` is NodePort 9000:30900 (`deploy/overlays/local/kustomization.yaml`) and that port is
 * the single contract for `R2_ENDPOINT`: `packages/server/.env.example`, the status probe below, and the API's boot log all name
 * it. The old compose-era `19000` row is gone; a value pointing there made every replay chunk read return `null` while the
 * session list (ClickHouse) still looked healthy.
 *
 * Browser UIs do not need a row: they go through Traefik on host port 80
 * (deploy/overlays/local/ingress.yaml) at http://jaeger.localhost and http://nango.localhost.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequestModule } from "node:http";
import { request as httpsRequest } from "node:https";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NS = "noname";
const ENV = join(ROOT, ".env");
const RDCTL = process.env.RDCTL_PATH ?? "rdctl";
const IS_WIN = process.platform === "win32";

/**
 * The one S3 port contract. Named once so the probe, `env` and any future check cannot drift apart again.
 */
export const S3_LOCAL_PORT = 30900;
export const S3_ENDPOINT = `http://127.0.0.1:${S3_LOCAL_PORT}`;

const SERVICES = [
  { local: 30432, env: "DATABASE_URL", url: "postgres://noname:noname_dev@127.0.0.1:30432/app" },
  { local: 30379, env: "REDIS_URL", url: "redis://127.0.0.1:30379" },
  { local: 30380, env: "CACHE_REDIS_URL", url: "redis://127.0.0.1:30380" },
  { local: 30123, env: "CLICKHOUSE_URL", url: "http://127.0.0.1:30123" },
  { local: 30200, env: "VAULT_ADDR", url: "http://127.0.0.1:30200" },
  { local: 30466, env: "KETO_READ_URL", url: "http://127.0.0.1:30466" },
  { local: 30467, env: "KETO_WRITE_URL", url: "http://127.0.0.1:30467" },
  // `env: null` on purpose: R2_* are server-scoped (packages/server/.env). Writing R2_ENDPOINT into the root .env would let a
  // stale root value shadow the server one â€” dotenv loads the root first and never overrides â€” which is how replay once broke.
  {
    local: S3_LOCAL_PORT,
    env: null,
    url: S3_ENDPOINT,
    label: "s3 (R2_ENDPOINT in packages/server/.env)",
  },
  { local: 8080, env: "ZITADEL_ISSUER", url: "http://localhost:8080" },
];

function run(cmd, args, opts = {}) {
  // bun run is a .cmd shim on Windows; CreateProcess cannot start it without a shell. kubectl/rdctl are .exe's.
  // Invoke cmd.exe explicitly instead of `shell: true` (which deprecates args without escaping).
  const viaShell = IS_WIN && cmd === "bun";
  const result = spawnSync(
    viaShell ? (process.env.ComSpec ?? "cmd.exe") : cmd,
    viaShell ? ["/d", "/s", "/c", ...["bun", ...args]] : args,
    {
      cwd: ROOT,
      encoding: "utf8",
      ...opts,
    },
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

function upsertEnv(key, value) {
  const content = existsSync(ENV) ? readFileSync(ENV, "utf8") : "";
  const pattern = new RegExp(`^${key}=.*$`, "m");
  const next = pattern.test(content)
    ? content.replace(pattern, `${key}=${value}`)
    : `${content.trimEnd()}\n${key}=${value}\n`;
  writeFileSync(ENV, next);
}

/**
 * Rancher-managed port forwards, for the services that cannot be a NodePort.
 *
 * `svc/zitadel` is ClusterIP and cannot become a NodePort: its EXTERNALPORT is baked into every token's `iss`, so
 * publishing it on another port would break issuer matching. Rancher exposes an internal API for exactly this
 * (`POST /v1/port_forwarding`), so the forward is created by the app that owns the cluster instead of by a shell
 * that dies. Non-admin ports must be > 1024.
 */
const RANCHER_FORWARDS = [
  { namespace: "noname", service: "zitadel", k8sPort: 8080, hostPort: 8080 },
];

function rdctl(args) {
  const result = spawnSync(RDCTL, args, { cwd: ROOT, encoding: "utf8" });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? "").trim(),
    err: (result.stderr ?? "").trim(),
  };
}

function ensureRancherForwards() {
  for (const forward of RANCHER_FORWARDS) {
    if (listening(forward.hostPort)) {
      console.log(
        `forward ${forward.service}:${forward.k8sPort} -> ${forward.hostPort} (already up)`,
      );
      continue;
    }
    const body = JSON.stringify(forward);
    const file = join(ROOT, ".rancher-forward.json");
    writeFileSync(file, body);
    const result = rdctl(["api", "-X", "POST", "/v1/port_forwarding", "--input", file]);
    rmSync(file, { force: true });
    if (!result.ok) {
      console.warn(`forward ${forward.service} failed: ${result.err || result.out}`);
      continue;
    }
    console.log(`forward ${forward.service}:${forward.k8sPort} -> ${forward.hostPort} (created)`);
  }
}
function listening(port) {
  const result = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `(Test-NetConnection 127.0.0.1 -Port ${port} -WarningAction SilentlyContinue -InformationLevel Quiet) -eq $true`,
    ],
    { encoding: "utf8" },
  );
  return result.stdout?.trim() === "True";
}

function probeHttp(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const request = httpRequest(url, { method: "GET", timeout: timeoutMs }, (response) => {
      response.resume();
      resolve({ answered: true, status: response.statusCode ?? 0 });
    });
    request.on("timeout", () => {
      request.destroy();
      resolve({ answered: false, status: 0 });
    });
    request.on("error", () => resolve({ answered: false, status: 0 }));
    request.end();
  });
}

function httpRequest(url, options, callback) {
  const parsed = new URL(url);
  const transport = parsed.protocol === "https:" ? httpsRequest : httpRequestModule;
  return transport(
    {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: parsed.pathname + parsed.search,
      ...options,
    },
    callback,
  );
}

/**
 * A TCP listener proves Rancher owns the forward, not that it has a backend.
 *
 * When Zitadel sat 0/1 for ten days (its readiness probe defaulted to a 1s timeout), the Service had no
 * endpoints: port 8080 still listened, so this check said "reachable" while every request hung and the
 * API's login answered 502. HTTP services are probed for a response, not just a socket.
 */
async function status() {
  console.log(run("kubectl", ["get", "nodes"]));
  console.log(run("kubectl", ["-n", NS, "get", "deploy"]));
  // Autoscalers are listed because their presence explains the pod counts: when they are present, `up` has not
  // parked them and any api/client/browser replica you scaled to 0 comes back.
  console.log(run("kubectl", ["-n", NS, "get", "hpa"]));
  let missing = 0;
  for (const service of SERVICES) {
    const label = service.label ?? service.env ?? String(service.local);
    if (!listening(service.local)) {
      missing += 1;
      console.log(`${service.local}\t${label}\tDOWN (no listener)`);
      continue;
    }
    if (!service.url?.startsWith("http")) {
      console.log(`${service.local}\t${label}\treachable`);
      continue;
    }
    const probePath = service.env === "ZITADEL_ISSUER" ? "/.well-known/openid-configuration" : "/";
    const probe = await probeHttp(`${service.url}${probePath}`);
    if (!probe.answered) {
      missing += 1;
      console.log(
        `${service.local}\t${label}\tDOWN (listening, no response - the forward has no backend; is the pod Ready?)`,
      );
    } else if (probe.status >= 500) {
      missing += 1;
      console.log(`${service.local}\t${label}\tDOWN (HTTP ${probe.status})`);
    } else {
      // The s3 line is the replay chunk path: when it is down every `getChunk` returns null and the admin lists sessions whose
      // bytes no longer exist, so the reachability check says what that costs instead of reporting a bare port.
      const hint =
        service.local === S3_LOCAL_PORT
          ? ` (replay chunks: R2_ENDPOINT must equal ${S3_ENDPOINT})`
          : "";
      console.log(`${service.local}\t${label}\treachable (HTTP ${probe.status})${hint}`);
    }
  }
  if (missing > 0) {
    console.log(
      `\n${missing} service(s) down - check the NodePorts in deploy/overlays/local/kustomization.yaml and that the pods are Ready.`,
    );
    process.exitCode = 1;
  }
}

function scaleAppsToZero() {
  run("kubectl", ["-n", NS, "delete", "hpa", "--all", "--ignore-not-found"]);
  run("kubectl", [
    "-n",
    NS,
    "scale",
    "deploy",
    "api",
    "worker",
    "client",
    "browser",
    "--replicas=0",
  ]);
}

/**
 * Local Jobs are one-shot and re-created by the overlay. Their pod templates are immutable, so once a
 * Job exists, `kubectl apply` fails with "field is immutable" whenever the manifest changes (as happened
 * with keto-migrate on 2026-12-14, aborting the rest of the apply). Deleting them first is safe here:
 * migrations and init steps are idempotent and the overlay recreates them.
 */
function applyLocalOverlay() {
  run("kubectl", ["-n", NS, "delete", "job", "--all", "--ignore-not-found"]);
  run("kubectl", ["apply", "-k", "deploy/overlays/local"]);
}

function up() {
  run("kubectl", ["get", "nodes"]);
  // Free the app pods before the overlay re-creates the HPAs. The laptop VM is 4 GiB; the transient
  // in-cluster api/client/browser pods otherwise leave postgres Pending with Insufficient memory while
  // the postgres rollout needs to land.
  scaleAppsToZero();
  applyLocalOverlay();
  // Park the autoscalers *before* scaling to 0.
  //
  // `spec.replicas` belongs to the HPA now (deploy/base/autoscaling.yaml): a bare `kubectl scale` is undone by the
  // next reconcile, which on this VM means an api replica, a client replica and a browser pod with a 2 GiB tmpfs
  // Chromium coming back on a laptop that runs the app on the host. Deleting the HPA objects is the documented way
  // to park a workload (deploy/README.md Â§3); `node scripts/rancher.mjs autoscale` re-applies them.
  scaleAppsToZero();
  // The host runs both schema steps (`db:migrate` here, `clickhouse:migrate` in dev:stack). The overlay's
  // in-cluster migration Jobs would race them and, for clickhouse-migrate, retry an image pull that does
  // not exist locally â€” see it stuck in ImagePullBackOff. Drop both.
  run("kubectl", [
    "-n",
    NS,
    "delete",
    "job",
    "migrate",
    "clickhouse-migrate",
    "--ignore-not-found",
  ]);
  run("kubectl", ["-n", NS, "rollout", "status", "deploy/postgres", "--timeout=180s"]);
  const database = SERVICES.find((service) => service.env === "DATABASE_URL");
  const databasePort = database?.local ?? 30432;
  if (!listening(databasePort)) {
    throw new Error(
      `postgres is not reachable on 127.0.0.1:${databasePort} â€” apply the local overlay so the NodePort exists`,
    );
  }
  run("bun", ["--filter", "@noname/server", "db:migrate"], {
    env: {
      ...process.env,
      DATABASE_URL: `postgres://noname:noname_dev@127.0.0.1:${databasePort}/app`,
    },
  });
  status();
}

/**
 * Re-apply the autoscalers that `up` parked.
 *
 * The overlay is what carries the local floors (api/client min 1, browser max 2), so applying base's
 * `autoscaling.yaml` alone would bring production numbers to a laptop. Deployments keep their current scale: they
 * carry no `spec.replicas`, so `apply` leaves the HPA's value alone and the HPA pulls them up to the local floor.
 */
function autoscale() {
  applyLocalOverlay();
  console.log(
    "autoscalers applied: api/client/browser will return to their local floors (1/1/1). To park them again, delete the HPAs first (node scripts/rancher.mjs up does it).",
  );
}

const command = process.argv[2] ?? "status";
try {
  if (command === "up") up();
  else if (command === "status") status();
  else if (command === "autoscale") autoscale();
  else if (command === "forwards") ensureRancherForwards();
  else if (command === "env") {
    for (const service of SERVICES) if (service.env) upsertEnv(service.env, service.url);
    console.log("env rewritten to the fixed local ports");
  } else {
    console.error(`unknown command ${command} (up | status | autoscale | env | forwards)`);
    process.exit(2);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
