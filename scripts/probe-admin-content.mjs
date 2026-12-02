import fs from "node:fs";

/**
 * Probe: what the admin content surface actually offers, so the walk can assert against real controls rather than guesses.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });

const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();

await page.goto("http://yogastore.localhost:5173/login", { waitUntil: "domcontentloaded" });
await page.fill("#email", "admin@zitadel.localhost");
await page.fill("#password", "NonameAdmin1!");
await Promise.all([
  page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 60_000 }).catch(() => {}),
  page.click('button[type="submit"]'),
]);
await page.waitForTimeout(2000);

for (const path of ["/admin/content", "/admin/pages", "/admin/layouts"]) {
  await page.goto(`http://yogastore.localhost:5173${path}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  const body = ((await page.textContent("body")) ?? "").replace(/\s+/g, " ").slice(0, 300);
  const buttons = await page.$$eval("button", (elements) =>
    elements
      .map((element) => (element.textContent ?? "").trim())
      .filter(Boolean)
      .slice(0, 12),
  );
  const rows = await page.$$eval("a[href], [role=row], li", (elements) => elements.length);
  console.log(`\n=== ${path} (${page.url()}) ===`);
  console.log(`text: ${body}`);
  console.log(`buttons: ${buttons.join(" | ")}`);
  console.log(`clickable rows: ${rows}`);
}

await browser.close();
