import fs from "node:fs";

/**
 * Drives the storefront checkout and reports **where it lands** — Stripe's hosted test Checkout, or an error. One step at a time: this script only gets as far as the payment page
 * and describes it, so the card-entry step can be written against reality rather than a guess.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });
const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const logs = [];
page.on("console", (message) => {
  if (message.type() === "error") logs.push(message.text().slice(0, 200));
});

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

const checkout = page.getByRole("button", { name: /^checkout$/i }).first();
console.log(`checkout control present: ${(await checkout.count()) > 0}`);
await checkout.click().catch((error) => console.log(`click failed: ${error.message}`));

// Give the redirect to Stripe a moment, then describe wherever we are.
for (let i = 0; i < 20; i += 1) {
  await page.waitForTimeout(1000);
  if (!page.url().includes("yogastore.localhost")) break;
}
console.log(`url: ${page.url()}`);
const text = ((await page.textContent("body")) ?? "").replace(/\s+/g, " ").slice(0, 400);
console.log(`text: ${text}`);
await page.screenshot({ path: `${OUT}/checkout-landing.png`, fullPage: false });

const inputs = await page.$$eval("input", (elements) =>
  elements.slice(0, 14).map((element) => ({
    name: element.getAttribute("name"),
    type: element.getAttribute("type"),
    placeholder: element.getAttribute("placeholder"),
  })),
);
console.log(`inputs: ${JSON.stringify(inputs)}`);
console.log(`console errors: ${logs.slice(0, 3).join(" | ") || "none"}`);
await browser.close();
