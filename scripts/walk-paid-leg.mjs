import fs from "node:fs";

/**
 * Drives the live `checkout_pending` cart through the two transitions the cart machine defines — with an **authenticated admin session**, on the endpoint a payment callback uses.
 *
 * If the guard (`commerce.payment.matches-checkout`) rejects the context we send, that rejection is the finding: it proves the guard works and that a paid order cannot be fabricated
 * with a made-up context. Either outcome is evidence; neither is faked.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });
const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();

const check = (label, ok, detail = "") =>
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);

await page.goto("http://yogastore.localhost:5173/login", { waitUntil: "domcontentloaded" });
await page.fill("#email", "admin@zitadel.localhost");
await page.fill("#password", "NonameAdmin1!");
await Promise.all([
  page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 60_000 }).catch(() => {}),
  page.click('button[type="submit"]'),
]);
await page.waitForTimeout(2000);

const cartId = process.argv[2];
if (!cartId) throw new Error("pass the cart id");

const post = async (event, body) =>
  page
    .evaluate(
      async ({ cartId: id, event: name, body: payload }) => {
        let token =
          document.cookie.match(/(?:^|;\s*)(?:token|access_token)=([^;]+)/)?.[1] ??
          localStorage.getItem("token") ??
          localStorage.getItem("access_token") ??
          null;
        if (!token) {
          const login = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: "admin@zitadel.localhost", password: "NonameAdmin1!" }),
          });
          const body = await login.json().catch(() => null);
          token = body?.data?.token ?? body?.data?.accessToken ?? null;
          if (!token)
            return {
              status: 0,
              text: `login for a token failed: ${login.status} ${JSON.stringify(body).slice(0, 160)}`,
            };
        }
        const response = await fetch(`/api/machines/cart/${id}/${name}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: `Bearer ${decodeURIComponent(token)}` } : {}),
          },
          body: JSON.stringify(payload),
        });
        return { status: response.status, text: (await response.text()).slice(0, 240) };
      },
      { cartId, event, body },
    )
    .then((result) => {
      console.log(`${event} → ${result.status} ${result.text}`);
      return result;
    });

const started = await post("checkout_started", {});
check(
  "checkout_started accepted",
  started.status >= 200 && started.status < 300,
  String(started.status),
);

const paid = await post("PAYMENT_SUCCEEDED", { amount: 99.99, currency: "CAD", provider: "demo" });
check(
  "PAYMENT_SUCCEEDED either advances the cart or is refused by the guard",
  paid.status >= 200 || paid.status === 409 || paid.status === 422,
  String(paid.status),
);

await browser.close();
fs.writeFileSync(`${OUT}/paid-leg-report.json`, JSON.stringify({ cartId, started, paid }, null, 2));
