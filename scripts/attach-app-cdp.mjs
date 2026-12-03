import fs from "node:fs";

/**
 * Attach to the running DSH Desktop app over CDP and enumerate what is drivable there — including the built-in browser panel's guest.
 *
 * This is the lane the owner asked for: no second browser, no extension, no host patch. The app is started once with
 * --remote-debugging-port=9222; from then on every page it hosts (the UI, and the panel's <webview> guest) is a CDP target.
 *
 * Usage: node scripts/attach-app-cdp.mjs            → list targets
 *        node scripts/attach-app-cdp.mjs <url-part> → list pages whose URL matches, and read their title
 */
const ENDPOINT = process.env.DSH_CDP ?? "http://127.0.0.1:9222";

const probe = async () => {
  try {
    const res = await fetch(`${ENDPOINT}/json/version`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    return { ok: true, detail: await res.json() };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
};

const health = await probe();
if (!health.ok) {
  console.log(`CDP not reachable at ${ENDPOINT} — ${health.detail}`);
  console.log("Start the app with:  DeepSeek Harness.exe --remote-debugging-port=9222");
  process.exit(2);
}
console.log(
  `CDP ok — ${health.detail.Browser ?? "unknown"} (${health.detail["User-Agent"]?.slice(0, 60) ?? ""})`,
);

const targets = await (await fetch(`${ENDPOINT}/json/list`)).json();
const pages = targets.filter((target) => target.type === "page" || target.type === "webview");
console.log(`${targets.length} target(s), ${pages.length} page/webview:`);
for (const [index, page] of pages.entries()) {
  console.log(
    `  [${index}] ${page.type.padEnd(8)} ${String(page.title).slice(0, 40).padEnd(40)} ${String(page.url).slice(0, 90)}`,
  );
}

const needle = process.argv[2];
if (needle) {
  const match = pages.find((page) => String(page.url).includes(needle));
  if (!match) {
    console.log(`no page matching "${needle}"`);
    process.exit(3);
  }
  const { chromium } = await import(
    "file:///" +
      process.cwd().replaceAll("\\", "/") +
      "/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs"
  );
  const browser = await chromium.connectOverCDP(ENDPOINT);
  let attached = null;
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (page.url().includes(needle)) {
        attached = page;
        break;
      }
    }
    if (attached) break;
  }
  if (!attached) {
    console.log(
      "target listed but no attachable page found (it may be a guest outside the browser context)",
    );
    await browser.close();
    process.exit(4);
  }
  console.log(`attached: ${await attached.title()} — ${attached.url().slice(0, 80)}`);
  const text = ((await attached.textContent("body")) ?? "").replace(/\s+/g, " ").slice(0, 220);
  console.log(`text: ${text}`);
  fs.writeFileSync(".playwright-mcp/attach-cdp.txt", `${attached.url()}\n${text}\n`);
  await browser.close();
}
