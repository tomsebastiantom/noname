import { execSync } from "node:child_process";
import fs from "node:fs";

/**
 * Finish the paid-order acceptance: storefront → cart → checkout → Stripe test Checkout → pay → verify from the database.
 *
 * The owner gave explicit full permission for this round. The sidebar lane cannot reach Stripe's card form (cross-origin iframes, no frame tool,
 * and a coordinate-mapping bug in the humanised driver), so the browser here is Chrome attached over CDP — the same lane that already created a
 * live `cs_test_…` session.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });
const { chromium } = await import(
  "file:///" +
    process.cwd().replaceAll("\\", "/") +
    "/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs"
);

const log = (label, detail = "") => console.log(`${label}${detail ? ` — ${detail}` : ""}`);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message.slice(0, 160)));

// 1. Build the cart.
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
const cart = (await page.textContent("body"))?.match(/Open cart (\d+)/)?.[1] ?? "?";
log("cart", `Open cart ${cart}`);

// 2. Go to Stripe.
await page
  .getByRole("button", { name: /^checkout$/i })
  .first()
  .click();
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(1000);
  if (page.url().includes("checkout.stripe.com")) break;
}
log("checkout url", page.url().slice(0, 64));
if (!page.url().includes("checkout.stripe.com")) {
  log(
    "STOP",
    `did not reach Stripe; page text: ${(await page.textContent("body"))?.replace(/\s+/g, " ").slice(0, 200)}`,
  );
  await browser.close();
  process.exit(2);
}

// 3. Find the frame that owns the card fields (Stripe renders them cross-origin).
let cardFrame = null;
for (let attempt = 0; attempt < 30 && !cardFrame; attempt += 1) {
  await page.waitForTimeout(1000);
  for (const frame of page.frames()) {
    const count = await frame
      .locator('input[name="cardnumber"], input[autocomplete="cc-number"]')
      .count()
      .catch(() => 0);
    if (count > 0) {
      cardFrame = frame;
      break;
    }
  }
}
if (!cardFrame) {
  log("STOP", "card fields never appeared in any frame");
  await page.screenshot({ path: `${OUT}/pay-no-fields.png` });
  await browser.close();
  process.exit(3);
}
log("card frame", (await cardFrame.title().catch(() => "")) || cardFrame.url().slice(0, 60));

// 4. Fill what Stripe asks for.
const fill = async (frame, selector, value, label) => {
  const field = frame.locator(selector).first();
  if ((await field.count().catch(() => 0)) === 0) return false;
  await field.click({ timeout: 10_000 }).catch(() => {});
  await field.fill(value, { timeout: 10_000 }).catch(async () => {
    await field.type(value, { delay: 40 }).catch(() => {});
  });
  log(`filled ${label}`, value.replace(/\d(?=\d{4})/g, "•"));
  return true;
};

const email = page.locator('input[name="email"], input[type="email"]').first();
if ((await email.count().catch(() => 0)) > 0) {
  await email.fill("admin@zitadel.localhost").catch(() => {});
  log("filled email");
}
await fill(
  cardFrame,
  'input[name="cardnumber"], input[autocomplete="cc-number"]',
  "4242424242424242",
  "card",
);
await fill(cardFrame, 'input[name="exp-date"], input[autocomplete="cc-exp"]', "1234", "expiry");
await fill(cardFrame, 'input[name="cvc"], input[autocomplete="cc-csc"]', "123", "cvc");
await fill(cardFrame, 'input[name="postal"], input[autocomplete="postal-code"]', "90210", "postal");
const name = cardFrame.locator('input[name="billingName"], input[autocomplete="name"]').first();
if ((await name.count().catch(() => 0)) > 0) await name.fill("Demo Admin").catch(() => {});
await page.screenshot({ path: `${OUT}/pay-filled.png` });

// 5. Pay.
const pay = page.getByRole("button", { name: /^pay|subscribe|complete order/i }).first();
if ((await pay.count().catch(() => 0)) === 0) {
  log("STOP", "no pay button found");
  await page.screenshot({ path: `${OUT}/pay-no-button.png` });
  await browser.close();
  process.exit(4);
}
await pay.click().catch((error) => log("pay click", error.message.slice(0, 120)));

// 6. Wait for the return trip and report.
for (let i = 0; i < 45; i += 1) {
  await page.waitForTimeout(1000);
  if (!page.url().includes("stripe.com")) break;
}
log("final url", page.url());
log("final text", ((await page.textContent("body"))?.replace(/\s+/g, " ") ?? "").slice(0, 200));
await page.screenshot({ path: `${OUT}/pay-result.png` });
log("page errors", errors.slice(0, 2).join(" | ") || "none");
await browser.close();

// 7. Verify from the database, not from the page.
const psql = (sql) =>
  execSync(
    `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "${sql}"`,
    {
      encoding: "utf8",
    },
  ).trim();
console.log("--- database ---");
console.log(
  `carts          ${psql("select aggregate_type || ' ' || current_state || ' ' || count(*) from state_machine_instances group by 1,2 order by 1,2").replaceAll("\n", " | ")}`,
);
console.log(
  `deliveries     ${psql("select count(*) || ' total / ' || count(queued_at) || ' marked' from comms_deliveries")}`,
);
console.log(
  `newest         ${psql("select channel || ' ' || status || ' queued_at=' || coalesce(queued_at::text,'null') || ' at ' || created_at from comms_deliveries order by created_at desc limit 2").replaceAll("\n", " | ")}`,
);
