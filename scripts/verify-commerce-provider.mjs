import { execSync } from "node:child_process";
import fs from "node:fs";

/**
 * The paid leg's readiness, as one command.
 *
 * Four links must hold for a forwarded payment event to reach a cart: Nango reachable · the Stripe integration provisioned · a **connection** for the tenant · the tenant's
 * `integrations` settings populated. This checks them in that order and names the first one that is missing, so the next attempt starts there instead of at "the checkout does not
 * work".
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

// 1. Nango reachable.
try {
  const res = await fetch(`${host}/health`, { signal: AbortSignal.timeout(5_000) });
  check("Nango reachable", res.ok, `${host} → ${res.status}`);
} catch (error) {
  check(
    "Nango reachable",
    false,
    `${host} → ${error instanceof Error ? error.message : String(error)}`,
  );
}

// 2. The Stripe integration exists in Nango (needs the secret).
if (!secret) {
  check("NANGO_SECRET_KEY present", false, "run `pnpm init:nango`");
} else {
  check("NANGO_SECRET_KEY present", true);
  const res = await fetch(`${host}/config/stripe`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  check("Stripe integration provisioned", res.status !== 404, `GET /config/stripe → ${res.status}`);

  // 3. A connection for the tenant — the link that needs a Stripe test key.
  const conn = await fetch(`${host}/connection/${connectionId}?provider_config_key=stripe`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  check(
    "Tenant has a Stripe connection",
    conn.ok,
    conn.ok
      ? connectionId
      : `${connectionId} → ${conn.status} (run: CREDENTIAL_API_KEY=rk_test_… pnpm init:nango:connect)`,
  );
}

// 4. The tenant's settings record the connection (what handleProviderWebhook resolves the org from).
const settings = execSync(
  `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "select coalesce(jsonb_pretty(data->'integrations'), 'null') from documents where type='tenant_settings' limit 1"`,
  { encoding: "utf8" },
).trim();
let integrations = null;
try {
  integrations = JSON.parse(settings);
} catch {
  integrations = null;
}
// Formatted JSON is not the string "{}": parse, then ask whether it has any key.
const populated =
  Boolean(integrations) && typeof integrations === "object" && Object.keys(integrations).length > 0;
check(
  "Tenant settings carry provider integrations",
  populated,
  populated ? "present" : "integrations: {} (no connection wired)",
);

console.log(
  failures === 0
    ? "provider path ready"
    : `${failures} link(s) missing — the first FAIL above is where to start`,
);
process.exit(failures === 0 ? 0 : 1);
