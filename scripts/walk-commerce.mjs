import fs from "node:fs";

/**
 * `SRV-CM-03` walk, the leg that was impossible until this round: **storefront checkout**, now that the commerce seed completes.
 *
 * It also checks the price rendering, because the first look showed `CADNaN` — a defect that a walk is supposed to surface.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });
const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
const check = (label, ok, detail = "") =>
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);

await page.goto("http://yogastore.localhost:5173/", {
  waitUntil: "domcontentloaded",
  timeout: 90_000,
});
await page.waitForTimeout(4000);

const home = (await page.textContent("body")) ?? "";
check(
  "commerce surface renders on the home page",
  /Featured products/i.test(home),
  home.replace(/\s+/g, " ").slice(0, 90),
);
check(
  "price is a number, not NaN",
  !/CAD\s*NaN/.test(home),
  (home.match(/CAD\s*\S+/) ?? ["(no price)"])[0],
);
await page.screenshot({ path: `${OUT}/walk-commerce-home.png` });

// Add to cart, then read the cart's own total: the state move is what creates an order later.
const addToCart = page.getByRole("button", { name: /add to cart/i }).first();
await addToCart.click();
await page.waitForTimeout(2500);
const afterAdd = (await page.textContent("body")) ?? "";
check(
  "adding to the cart changes the cart",
  /Open cart [1-9]|1 item/i.test(afterAdd),
  (afterAdd.match(/Open cart \d+/) ?? ["(unknown)"])[0],
);
await page.screenshot({ path: `${OUT}/walk-commerce-cart.png` });

const checkout = page.getByRole("button", { name: /^checkout$/i }).first();
const hasCheckout = (await checkout.count()) > 0;
if (hasCheckout) {
  await checkout.click();
  await page.waitForTimeout(3000);
}
const afterCheckout = ((await page.textContent("body")) ?? "").replace(/\s+/g, " ");
check(
  "checkout is reachable from the cart",
  hasCheckout,
  hasCheckout ? afterCheckout.slice(0, 90) : "no checkout control",
);
await page.screenshot({ path: `${OUT}/walk-commerce-checkout.png` });

await browser.close();
fs.writeFileSync(
  `${OUT}/walk-commerce-report.json`,
  JSON.stringify(
    {
      home: home.slice(0, 600),
      afterAdd: afterAdd.slice(0, 600),
      afterCheckout: afterCheckout.slice(0, 600),
      errors,
    },
    null,
    2,
  ),
);
console.log(
  `console/page errors: ${errors.length === 0 ? "none" : errors.slice(0, 3).join(" | ")}`,
);
