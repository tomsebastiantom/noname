import fs from "node:fs";

/**
 * Open the "浏览器 / Browser" panel inside the DSH app by clicking its menu entry over CDP, then report what the app exposes afterwards.
 *
 * With --remote-debugging-port the app's own renderer is a CDP target; the panel it opens is whatever surface the plugin uses (webview, iframe or BrowserView),
 * so the target list is re-read after the click rather than assumed.
 */
const ENDPOINT = process.env.DSH_CDP ?? "http://127.0.0.1:9222";
const { chromium } = await import(
  `file:///${process.cwd().replaceAll("\\", "/")}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`
);

const listTargets = async () => {
  const targets = await (await fetch(`${ENDPOINT}/json/list`)).json();
  return targets.filter((t) => t.type === "page" || t.type === "webview" || t.type === "iframe");
};

const browser = await chromium.connectOverCDP(ENDPOINT);
const contexts = browser.contexts();
const page =
  contexts.flatMap((c) => c.pages()).find((p) => p.url().startsWith("dsh-app:")) ??
  contexts[0]?.pages()[0];
if (!page) {
  console.log("no app page found");
  process.exit(2);
}
console.log(`app page: ${await page.title()} — ${page.url()}`);
console.log(
  `frames (${page.frames().length}): ${
    page
      .frames()
      .map((f) => f.url().slice(0, 70))
      .join(" | ") || "none"
  }`,
);

// Find a clickable entry that opens the browser panel.
const candidates = await page.evaluate(() => {
  const wanted = /浏览器|Browser|网页/i;
  const nodes = [
    ...document.querySelectorAll('button, [role="menuitem"], [role="button"], a, [data-testid]'),
  ];
  return nodes
    .filter(
      (node) =>
        wanted.test(node.textContent ?? "") ||
        wanted.test(node.getAttribute("aria-label") ?? "") ||
        wanted.test(node.getAttribute("title") ?? ""),
    )
    .slice(0, 8)
    .map((node) => ({
      tag: node.tagName,
      text: (node.textContent ?? "").trim().slice(0, 30),
      aria: node.getAttribute("aria-label") ?? "",
    }));
});
console.log(`candidates: ${JSON.stringify(candidates)}`);

const clicked = await page.evaluate(() => {
  const want = /浏览器|Browser/i;
  const nodes = [...document.querySelectorAll('button, [role="menuitem"], [role="button"], a')];
  const target = nodes.find(
    (n) => want.test(n.textContent ?? "") || want.test(n.getAttribute("aria-label") ?? ""),
  );
  if (!target) return null;
  target.click();
  return (target.textContent ?? "").trim().slice(0, 40);
});
console.log(`clicked: ${clicked ?? "nothing"}`);

await page.waitForTimeout(4000);
console.log(
  `after click, frames (${page.frames().length}): ${page
    .frames()
    .map((f) => f.url().slice(0, 70))
    .join(" | ")}`,
);
console.log(
  `targets now: ${(await listTargets()).map((t) => `${t.type}:${t.url.slice(0, 60)}`).join(" | ")}`,
);
fs.writeFileSync(
  ".playwright-mcp/app-browser-open.txt",
  `${page.url()}\n${(await listTargets()).map((t) => `${t.type} ${t.url}`).join("\n")}\n`,
);
await browser.close();
