import { execSync } from "node:child_process";
import fs from "node:fs";

/**
 * The paid leg's readiness, as one command.
 *
 * Four links must hold for a forwarded payment event to reach a cart: Nango reachable · the Stripe integration provisioned · a **connection** for the tenant · the tenant's
 * `integrations` settings populated. This checks them in that order and names the first one that is missing, so the next attempt starts there instead of at "the checkout does not
 * work".
 *
 * Every probe is caught: a dead dependency (a stopped port-forward, a cluster that is down) is a **finding to report**, never an exception that hides the other three checks.
 *
 * Usage: `node scripts/verify-commerce-provider.mjs`
 */
const env = fs.readFileSync(".env", "utf8");
const get = (key) => (env.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1] ?? "").trim();

const host = get("NANGO_HOST") || "http://localhost:3003";
const secret = get("NANGO_SECRET_KEY");
const connectionId = `${get("STORE_SLUG") || "yogastore"}-stripe-test`;

let failures = 0;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

/** Probe helper: returns the failure instead of throwing it. */
const probe = async (url, init = {}) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000), ...init });
    return { ok: res.ok, status: res.status, error: null };
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) };
  }
};

const describe = (result) => (result.error ? result.error : String(result.status));

// 1. Nango reachable (its port-forward is a separate process and dies quietly).
{
  const res = await probe(`${host}/health`);
  check("Nango reachable", res.ok, `${host} → ${describe(res)}`);
}

// 2. The Stripe integration exists in Nango.
if (!secret) {
  check("NANGO_SECRET_KEY present", false, "run `pnpm init:nango`");
} else {
  check("NANGO_SECRET_KEY present", true);
  const res = await probe(`${host}/config/stripe`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  check("Stripe integration provisioned", res.ok, `GET /config/stripe → ${describe(res)}`);

  // 3. A connection for the tenant — the link that needs a Stripe test key.
  const conn = await probe(`${host}/connection/${connectionId}?provider_config_key=stripe`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  check(
    "Tenant has a Stripe connection",
    conn.ok,
    conn.ok
      ? connectionId
      : `${connectionId} → ${describe(conn)} (run: CREDENTIAL_API_KEY=rk_test_… pnpm init:nango:connect)`,
  );
}

// 4. The tenant's settings record the connection — what `handleProviderWebhook` resolves the org from.
let settings = "";
let clusterError = null;
try {
  settings = execSync(
    `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "select coalesce(jsonb_pretty(data->'integrations'), 'null') from documents where type='tenant_settings' limit 1"`,
    { encoding: "utf8", stdio: "pipe" },
  ).trim();
} catch (error) {
  clusterError = (error instanceof Error ? error.message : String(error))
    .split("\n")[0]
    .slice(0, 120);
}

if (clusterError) {
  check("Cluster reachable for the tenant read", false, clusterError);
} else {
  let integrations = null;
  try {
    integrations = JSON.parse(settings);
  } catch {
    integrations = null;
  }
  // Formatted JSON is not the string "{}": parse, then ask whether it has any key.
  const populated =
    Boolean(integrations) &&
    typeof integrations === "object" &&
    Object.keys(integrations).length > 0;
  check(
    "Tenant settings carry provider integrations",
    populated,
    populated ? "present" : "integrations: {} (no connection wired)",
  );
}

console.log(
  failures === 0
    ? "provider path ready"
    : `${failures} link(s) missing — the first FAIL above is where to start`,
);
process.exit(failures === 0 ? 0 : 1);
