/**
 * Provisions self-hosted Nango for local dev — no dashboard clicks:
 * admin signup (API) → email verify (DB) → adopt env secret key →
 * configure signed provider callback → Stripe integration (API, idempotent).
 * Requires: Nango reachable at NANGO_HOST (local dev: the Rancher Desktop port-forward to
 * `noname/nango server`) and the Postgres that holds the Nango database (default: `kubectl exec` into the
 * cluster; override with NANGO_PSQL_EXEC).
 *
 * Run: pnpm init:nango
 */
import "dotenv/config";
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const NANGO_HOST = process.env.NANGO_HOST ?? "http://localhost:3003";
// The API runs on the host in local dev, so Nango's provider callback must come back to localhost.
// `host.docker.internal` only exists inside a container, which is no longer where the API runs.
// The API's port, not 3000: Windows reserves 2964–3063, and 3000 is documented as unusable here. A callback registered against a port nothing serves is a silently dead webhook.
const API_PORT = process.env.PORT ?? "3100";
const NANGO_WEBHOOK_BASE_URL = process.env.NANGO_WEBHOOK_BASE_URL ?? `http://localhost:${API_PORT}`;
const NANGO_PROVIDER_WEBHOOK_URL = `${NANGO_WEBHOOK_BASE_URL.replace(/\/$/, "")}/api/integrations/nango/incoming`;

// Fail loudly rather than registering a callback that cannot reach anything: this is exactly how a provider path dies quietly.
{
  const callbackPort = new URL(NANGO_WEBHOOK_BASE_URL).port || "80";
  if (callbackPort !== String(API_PORT)) {
    throw new Error(
      `NANGO_WEBHOOK_BASE_URL (${NANGO_WEBHOOK_BASE_URL}) points at port ${callbackPort} but the API serves ${API_PORT} — the provider callback cannot reach the API. Set NANGO_WEBHOOK_BASE_URL or PORT.`,
    );
  }
}
const ADMIN_NAME = process.env.NANGO_ADMIN_NAME ?? "Noname Admin";
const ADMIN_EMAIL = process.env.NANGO_ADMIN_EMAIL ?? "admin@noname.localhost";
const ADMIN_PASSWORD = process.env.NANGO_ADMIN_PASSWORD ?? "NonameDev123!x";

function sh(cmd: string): string {
  return execSync(cmd, { encoding: "utf8", cwd: ROOT });
}

/**
 * Run one SQL statement against the Nango database.
 *
 * The Nango database does not live in compose any more — it is a database inside the cluster's Postgres — so
 * this shells out to `kubectl exec` by default. `NANGO_PSQL_EXEC` overrides the command prefix for other
 * deployments (compose pods, a bastion, a plain `psql`).
 */
const PSQL_EXEC =
  process.env.NANGO_PSQL_EXEC?.trim() || "kubectl -n noname exec deploy/postgres -- psql -U noname";

function psql(db: string, sql: string): string {
  const safe = sql.replace(/"/g, '\\"');
  return sh(`${PSQL_EXEC} -d ${db} -t -c "${safe}"`).trim();
}

async function waitForHealth(): Promise<void> {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${NANGO_HOST}/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Nango not healthy at ${NANGO_HOST}`);
}

async function nangoApi(
  path: string,
  secret: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${NANGO_HOST}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let json: unknown = null;
  try {
    json = (await res.json()) as unknown;
  } catch {
    // ignore
  }
  return { status: res.status, json };
}

function setEnvVar(file: string, key: string, value: string): void {
  let content = "";
  try {
    content = readFileSync(file, "utf8");
  } catch {
    // create
  }
  const line = `${key}=${value}`;
  if (new RegExp(`^${key}=`, "m").test(content)) {
    content = content.replace(new RegExp(`^${key}=.*$`, "m"), line);
  } else {
    if (content.length > 0 && !content.endsWith("\n")) content += "\n";
    content += `${line}\n`;
  }
  writeFileSync(file, content);
}

function configureProviderWebhook(): void {
  const existingKey = psql(
    "nango",
    "SELECT COALESCE(hmac_key, '') FROM nango._nango_environments WHERE name = 'dev' ORDER BY id ASC LIMIT 1;",
  );
  const signingKey = existingKey || randomBytes(32).toString("hex");
  const escapedUrl = NANGO_PROVIDER_WEBHOOK_URL.replace(/'/g, "''");
  const escapedKey = signingKey.replace(/'/g, "''");
  psql(
    "nango",
    `UPDATE nango._nango_environments SET webhook_url = '${escapedUrl}', hmac_enabled = true, hmac_key = '${escapedKey}', always_send_webhook = true, updated_at = NOW() WHERE id = (SELECT id FROM nango._nango_environments WHERE name = 'dev' ORDER BY id ASC LIMIT 1);`,
  );
  setEnvVar(join(ROOT, ".env"), "NANGO_WEBHOOK_BASE_URL", NANGO_WEBHOOK_BASE_URL);
  setEnvVar(join(ROOT, ".env"), "NANGO_WEBHOOK_SIGNING_KEY", signingKey);
  setEnvVar(join(ROOT, "packages/server/.env"), "NANGO_WEBHOOK_BASE_URL", NANGO_WEBHOOK_BASE_URL);
  setEnvVar(join(ROOT, "packages/server/.env"), "NANGO_WEBHOOK_SIGNING_KEY", signingKey);
  console.log(`Nango provider webhook configured → ${NANGO_PROVIDER_WEBHOOK_URL}`);
  console.log("Nango webhook HMAC signing key stored in local environment files only.");
}

async function main(): Promise<void> {
  console.log("Waiting for Nango...");
  await waitForHealth();

  console.log("Ensuring admin account (signin probe, then signup)...");
  const credentials = JSON.stringify({
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
  });
  async function canSignIn(): Promise<boolean> {
    try {
      const res = await fetch(`${NANGO_HOST}/api/v1/account/signin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: credentials,
      });
      return res.ok;
    } catch {
      return false;
    }
  }
  if (!(await canSignIn())) {
    let signedUp = await canSignIn();
    for (let i = 0; i < 3 && !signedUp; i++) {
      try {
        const res = await fetch(`${NANGO_HOST}/api/v1/account/signup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: ADMIN_NAME, email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
        });
        if (res.status === 429) {
          // Signup is rate-limited — back off hard.
          console.log("Signup rate-limited, waiting 90s...");
          await new Promise((r) => setTimeout(r, 90_000));
          continue;
        }
        signedUp = res.ok || (await canSignIn());
      } catch {
        // Nango still migrating — retry.
      }
      if (!signedUp) await new Promise((r) => setTimeout(r, 15_000));
    }
    if (!signedUp) {
      throw new Error("Nango admin not ready (migrations still running?)");
    }
  } else {
    console.log("Admin already exists.");
  }

  console.log("Verifying email (dev only, direct DB)...");
  psql(
    "nango",
    `UPDATE nango._nango_users SET email_verified = true WHERE email = '${ADMIN_EMAIL}';`,
  );

  console.log("Adopting environment secret key...");
  // Nango resolves environments first-match: adopt the OLDEST dev row.
  // (Repeated boots seed duplicate rows; newest is not live.)
  const secret = psql(
    "nango",
    `SELECT secret_key FROM nango._nango_environments WHERE name = 'dev' ORDER BY id ASC LIMIT 1;`,
  )
    .trim()
    .replace(/^=/, "");
  if (!secret || secret.length < 8) {
    throw new Error("Could not read Nango dev secret key");
  }
  setEnvVar(join(ROOT, ".env"), "NANGO_SECRET_KEY", secret.replace(/^=/, ""));

  setEnvVar(join(ROOT, "packages/server/.env"), "NANGO_SECRET_KEY", secret.replace(/^=/, ""));
  setEnvVar(join(ROOT, "packages/server/.env"), "NANGO_HOST", NANGO_HOST);

  configureProviderWebhook();

  console.log("Ensuring Stripe integration...");
  const list = await nangoApi("/integrations", secret);
  const configs = (list.json as { configs?: Array<{ unique_key?: string }> } | null)?.configs ?? [];
  if (!configs.some((c) => c.unique_key === "stripe")) {
    const created = await nangoApi("/integrations", secret, {
      method: "POST",
      body: { unique_key: "stripe", provider: "stripe-api-key", display_name: "Stripe" },
    });
    if (created.status !== 200 && created.status !== 201) {
      const error = created.json as { error?: { errors?: Array<{ message?: string }> } } | null;
      const alreadyExists = error?.error?.errors?.some((item) =>
        item.message?.toLowerCase().includes("unique key already exists"),
      );
      if (!alreadyExists) {
        throw new Error(`Stripe integration create failed: ${created.status}`);
      }
      console.log("Stripe integration already exists.");
    }
  } else {
    console.log("Stripe integration already exists.");
  }

  console.log("Nango ready: admin + secret key + Stripe integration.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
