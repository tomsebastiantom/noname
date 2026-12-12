import { execSync } from "node:child_process";

/**
 * The paid leg over HTTP: authenticate through the API's own login endpoint, then issue the cart aggregate's two transitions against the live `checkout_pending` cart.
 *
 * No browser, no scraping, no forged token — the same two calls a payment callback makes, with the demo admin's credential. Whatever the guard decides is the recording.
 */
const API = "http://127.0.0.1:8787";
const HOST = "yogastore.localhost";

async function post(path, body, token) {
  const response = await fetch(`${API}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: HOST,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  return { status: response.status, text: text.slice(0, 300) };
}

const cartId = process.argv[2];
if (!cartId) throw new Error("cart id required");

const login = await post("/api/auth/yogastore/login", {
  email: "admin@zitadel.localhost",
  password: "NonameAdmin1!",
});
console.log(`login → ${login.status} ${login.text.slice(0, 160)}`);

let token = null;
try {
  const parsed = JSON.parse(login.text);
  token = parsed?.data?.token ?? parsed?.data?.accessToken ?? parsed?.token ?? null;
} catch {
  token = null;
}
if (!token) {
  // The login response is truncated for logging; re-ask in full to look for a token field.
  const full = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", host: HOST },
    body: JSON.stringify({ email: "admin@zitadel.localhost", password: "NonameAdmin1!" }),
  });
  const body = await full.json().catch(() => null);
  console.log(`login body keys: ${body ? Object.keys(body).join(",") : "(unparsed)"}`);
  for (const [key, value] of Object.entries(body ?? {})) {
    if (key === "data" && value && typeof value === "object")
      console.log(`data keys: ${Object.keys(value).join(",")}`);
  }
  token = body?.data?.token ?? body?.data?.accessToken ?? null;
}

if (!token) {
  console.log(
    "NO TOKEN — the login endpoint did not return one under the expected names; recording rather than guessing.",
  );
  process.exitCode = 2;
} else {
  const started = await post(`/api/runtime/cart/${cartId}/checkout_started`, {}, token);
  console.log(`checkout_started → ${started.status} ${started.text}`);
  const paid = await post(
    `/api/runtime/cart/${cartId}/PAYMENT_SUCCEEDED`,
    { amount: 99.99, currency: "CAD" },
    token,
  );
  console.log(`PAYMENT_SUCCEEDED → ${paid.status} ${paid.text}`);

  const state = execSync(
    `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "select current_state from state_machine_instances where id='${cartId}'"`,
    { encoding: "utf8" },
  ).trim();
  console.log(`cart state now: ${state}`);
  const deliveries = execSync(
    `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "select count(*), count(queued_at) from comms_deliveries"`,
    { encoding: "utf8" },
  ).trim();
  console.log(`comms_deliveries (total|marked): ${deliveries}`);
}
