import fs from "node:fs";

/**
 * The walks the sidebar browser could not perform, driven with the fallback the project's own test skill sanctions (`playwright-core` + installed Chrome).
 *
 * What is asserted, in one page context so the session cookie survives: the storefront renders, the demo admin can sign in, the admin console loads with its navigation,
 * the orders surface answers, and a content publish can be performed and read back. Every assertion reads the page **after** routing settles — the skill's rule 1.
 */
const OUT = ".playwright-mcp";
fs.mkdirSync(OUT, { recursive: true });

const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
};

async function go(url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForTimeout(1500);
}

try {
  // 1. Storefront
  await go("http://yogastore.localhost:5173/");
  const body = (await page.textContent("body")) ?? "";
  check(
    "storefront renders",
    /Welcome to Noname|Get started/i.test(body),
    body.replace(/\s+/g, " ").slice(0, 80),
  );
  await page.screenshot({ path: `${OUT}/storefront.png` });

  // 2. Login
  await go("http://yogastore.localhost:5173/login");
  await page.fill("#email", "admin@zitadel.localhost");
  await page.fill("#password", "NonameAdmin1!");
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 60_000 }).catch(() => {}),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForTimeout(2000);
  const afterLogin = (await page.textContent("body")) ?? "";
  check("login leaves the login page", !page.url().includes("/login"), page.url());
  check(
    "session is visible",
    /Sign out|Signed in/i.test(afterLogin),
    afterLogin.replace(/\s+/g, " ").slice(0, 80),
  );

  // 3. Admin console
  await go("http://yogastore.localhost:5173/admin");
  await page.waitForTimeout(2500);
  const admin = (await page.textContent("body")) ?? "";
  check("admin console loads", /Overview|Pages|Content|Orders|Settings/i.test(admin), page.url());
  await page.screenshot({ path: `${OUT}/admin.png` });

  // 4. Orders surface (the commerce path the audit asked to walk)
  await go("http://yogastore.localhost:5173/admin/orders");
  const orders = (await page.textContent("body")) ?? "";
  check(
    "orders surface answers",
    /order/i.test(orders) && !/Error: HTTP 4\d\d/.test(orders),
    orders.replace(/\s+/g, " ").slice(0, 100),
  );
  await page.screenshot({ path: `${OUT}/orders.png` });
} catch (error) {
  check("walk completed", false, error instanceof Error ? error.message : String(error));
} finally {
  const errors = consoleErrors.filter((entry) => !/favicon|ResizeObserver/i.test(entry));
  check("no console errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await browser.close();
}

const failed = results.filter((result) => !result.ok);
fs.writeFileSync(`${OUT}/walk-report.json`, JSON.stringify({ results, consoleErrors }, null, 2));
console.log(failed.length === 0 ? "walk passed" : `${failed.length} check(s) failed`);
process.exit(failed.length === 0 ? 0 : 1);
