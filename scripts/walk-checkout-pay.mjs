import fs from "node:fs";

/**
 * The full paid leg in a real browser: storefront → cart → checkout → **Stripe test Checkout** → test card → back to the site.
 *
 * Stripe's hosted page is a third-party app; the script waits for its card fields to exist before typing, and reports what it saw if they do not. The evidence this run is
 * looking for is not the page: it is `machine_instances.current_state = paid` and a new `comms_deliveries` row afterwards.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });
const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message.slice(0, 160)));

const say = (label, detail = "") => console.log(`${label}${detail ? ` — ${detail}` : ""}`);

// 1. Fill a cart.
await page.goto("http://yogastore.localhost:5173/", {
  waitUntil: "domcontentloaded",
  timeout: 90_000,
});
await page.waitForTimeout(4000);
await page
  .getByRole("button", { name: /add to cart/i })
  .first()
  .click();
await page.waitForTimeout(2500);
say(
  "cart",
  (await page.textContent("body").catch(() => ""))?.match(/Open cart \d+/)?.[0] ?? "unknown",
);

// 2. Go to Stripe.
await page
  .getByRole("button", { name: /^checkout$/i })
  .first()
  .click();
for (let i = 0; i < 30; i += 1) {
  await page.waitForTimeout(1000);
  if (page.url().includes("checkout.stripe.com")) break;
}
say("stripe checkout", page.url().slice(0, 60));
await page.waitForLoadState("domcontentloaded").catch(() => {});

// 3. Wait for the card fields (Stripe's page is a third-party app and loads asynchronously).
const cardField = page
  .locator('input[name="cardnumber"], input[autocomplete="cc-number"], input[placeholder*="1234"]')
  .first();
await cardField.waitFor({ timeout: 45_000 }).catch(() => {});
const fieldCount = await page.locator("input").count();
say("card fields", String(fieldCount));
if (fieldCount === 0) {
  await page.screenshot({ path: `${OUT}/stripe-no-fields.png` });
  say("page text", ((await page.textContent("body")) ?? "").replace(/\s+/g, " ").slice(0, 300));
  await browser.close();
  process.exit(2);
}

const fill = async (selector, value) => {
  const field = page.locator(selector).first();
  if ((await field.count()) === 0) return false;
  await field.click({ timeout: 5_000 }).catch(() => {});
  await field.fill(value, { timeout: 5_000 }).catch(() => {});
  return true;
};

const email = await page.locator('input[name="email"], input[type="email"]').first();
if ((await email.count()) > 0) await email.fill("admin@zitadel.localhost").catch(() => {});

await fill(
  'input[name="cardnumber"], input[autocomplete="cc-number"], input[placeholder*="1234"]',
  "4242424242424242",
);
await fill(
  'input[name="exp-date"], input[autocomplete="cc-exp"], input[placeholder*="MM"]',
  "1234",
);
await fill('input[name="cvc"], input[autocomplete="cc-csc"], input[placeholder*="CVC"]', "123");
await fill(
  'input[name="postal"], input[autocomplete="postal-code"], input[placeholder*="ZIP"]',
  "90210",
);
await fill('input[name="billingName"], input[autocomplete="name"]', "Demo Admin");
await page.screenshot({ path: `${OUT}/stripe-filled.png` });

// 4. Pay.
const payButton = page.getByRole("button", { name: /^pay|subscribe|complete order/i }).first();
if ((await payButton.count()) > 0) {
  await payButton.click().catch((error) => say("pay click failed", error.message.slice(0, 120)));
} else {
  say("pay button", "not found");
}

// 5. Wait to come back, then report.
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(1000);
  if (!page.url().includes("stripe.com")) break;
}
say("final url", page.url());
say(
  "final text",
  ((await page.textContent("body").catch(() => "")) ?? "").replace(/\s+/g, " ").slice(0, 200),
);
await page.screenshot({ path: `${OUT}/paid-result.png` });
say("page errors", errors.slice(0, 2).join(" | ") || "none");
await browser.close();
