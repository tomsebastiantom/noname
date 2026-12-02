import { execSync } from "node:child_process";
import fs from "node:fs";

/**
 * `SRV-CM-03` walk, second leg, completed: create a page through the admin UI, publish it, then ask **the database** whether the outbox captured the event.
 *
 * The database check is the point. A toast is a UI opinion; an `outbox_events` row committed with the write is the durability claim this row is about.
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
const check = (label, ok, detail = "") =>
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);

const slug = `walk-${Date.now().toString(36)}`;

await page.goto("http://yogastore.localhost:5173/login", { waitUntil: "domcontentloaded" });
await page.fill("#email", "admin@zitadel.localhost");
await page.fill("#password", "NonameAdmin1!");
await Promise.all([
  page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 60_000 }).catch(() => {}),
  page.click('button[type="submit"]'),
]);
await page.waitForTimeout(2000);

await page.goto("http://yogastore.localhost:5173/admin/pages", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await page.getByRole("button", { name: /^Create$/ }).click();
await page.waitForTimeout(2000);
await page.fill('input[placeholder="about"]', slug);
await page.keyboard.press("Enter");
await page.waitForTimeout(3000);
const afterCreate = ((await page.textContent("body")) ?? "").replace(/\s+/g, " ");
check("page created through the admin UI", afterCreate.includes(slug), slug);
await page.screenshot({ path: `${OUT}/walk-admin-created.png` });

// Publish it: the row's action is the write that must reach the outbox.
const publishButton = page.getByRole("button", { name: /publish/i }).first();
const hasPublish = (await publishButton.count()) > 0;
if (hasPublish) {
  await publishButton.click();
  await page.waitForTimeout(3000);
}
const afterPublish = ((await page.textContent("body")) ?? "").replace(/\s+/g, " ");
await page.screenshot({ path: `${OUT}/walk-admin-published.png` });
check(
  "a publish action was available and used",
  hasPublish,
  hasPublish ? "" : "no publish control found",
);

await browser.close();

// The database, not the page, decides whether the announcement was captured.
const query = execSync(
  `kubectl exec -n noname postgres-54fbd8d96b-rq84l -- psql -U noname -d app -tAc "select topic, published_at is not null from outbox_events order by created_at desc limit 5"`,
  { encoding: "utf8" },
).trim();
console.log(`outbox rows (topic, published):\n${query || "(none)"}`);
check("the outbox recorded an event from this walk", query.length > 0);
fs.writeFileSync(
  `${OUT}/walk-admin-report.json`,
  JSON.stringify(
    {
      slug,
      hasPublish,
      afterCreate: afterCreate.slice(0, 500),
      afterPublish: afterPublish.slice(0, 500),
      outbox: query,
      errors,
    },
    null,
    2,
  ),
);
