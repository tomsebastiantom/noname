#!/usr/bin/env node
/**
 * Preview staging checks — the RFC-PREVIEW-002 S4 script as an operator-runnable checklist.
 *
 * The five S4 checks need a seeded tenant and a browser; three of them are also unauthenticated HTTP
 * facts, and those are the ones a script can prove. So this runs every check that needs no credential,
 * prints the checks that need a human with the exact steps and expected result, and writes a report the
 * PR can quote. Exit code 1 if a probe fails, 0 if every probe passed (manual boxes stay unchecked until
 * a person ticks them — a script cannot sign in as an admin for you, and pretending it can is how "the
 * staging script passed" becomes a lie).
 *
 * Usage:
 *   node scripts/preview-staging-checks.mjs --base=https://yogastore.example.com --site=<siteId>
 *   node scripts/preview-staging-checks.mjs --base=http://yogastore.localhost:5173 --site=<siteId> --json
 *
 * `--site` is the edge site id (the org id the storefront resolves). Probe 1 cannot ask for an audience
 * without it: the route 404s an unknown site before it authorizes the preview.
 */

import { writeFileSync } from "node:fs";

const DEFAULT_TIMEOUT_MS = 15_000;

function parseArgs(argv) {
  const options = { base: null, site: null, json: false, out: null, timeoutMs: DEFAULT_TIMEOUT_MS };
  for (const argument of argv) {
    if (argument === "--json") options.json = true;
    else if (argument.startsWith("--base=")) options.base = argument.slice("--base=".length);
    else if (argument.startsWith("--site=")) options.site = argument.slice("--site=".length);
    else if (argument.startsWith("--out=")) options.out = argument.slice("--out=".length);
    else if (argument.startsWith("--timeout=")) {
      const parsed = Number(argument.slice("--timeout=".length));
      if (Number.isFinite(parsed) && parsed > 0) options.timeoutMs = parsed;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

/**
 * S4's five checks. `manual` means a browser and a seeded tenant; the probe named in `probe` is the part
 * that can be asserted over HTTP without one.
 */
const S4_CHECKS = [
  {
    id: "S4.1",
    title: "An audience preview opens the bound variant",
    steps: [
      "Sign in as a tenant admin on the staging host.",
      "Open Admin → Audiences, choose an audience with an ACTIVE binding for `/`.",
      "Click “Preview storefront”.",
    ],
    expected:
      "A new tab shows the bound variant; the banner names the audience and the variant; the URL carries `previewAudience`.",
    probe: null,
  },
  {
    id: "S4.2",
    title: "Preview events are tagged, live events are not",
    steps: [
      "In the preview tab, click any interactive element and open DevTools → Network.",
      "Find the analytics batch request.",
      "Repeat the same click on the live site (no preview).",
    ],
    expected:
      "The preview event's `meta` contains `preview: true`; the live event's does not. `page_view` is absent from the preview.",
    probe: null,
  },
  {
    id: "S4.3",
    title: "A missing binding renders the default, not an error",
    steps: [
      "Pick an audience whose active binding is for another page (or remove the `/` binding).",
      "Open its preview storefront link.",
    ],
    expected:
      "The page renders the default variant and the banner says “no binding for this page”; no blank page, no error.",
    probe: null,
  },
  {
    id: "S4.4",
    title: "A signed-out visitor gets 403, never a login redirect",
    steps: [
      "Open the same preview URL in a private window with no session.",
      "Also request the edge schema directly: see probe 1.",
    ],
    expected:
      "403 and “Preview requires a tenant admin sign-in”; nothing renders as the audience; no redirect to /login.",
    probe: "anonymous-audience-preview",
  },
  {
    id: "S4.5",
    title: "Exit preview removes the banner, the parameter and the tag",
    steps: ["As the admin, click “Exit preview”."],
    expected:
      "Banner disappears, `previewAudience` is gone from the URL, and the next event's `meta` has no `preview`.",
    probe: "cross-site-exit-refused",
  },
];

const VIEW_CONTEXT_CHECKS = [
  {
    id: "D1.1",
    title: "The editor toolbar selects locale / audience / revision",
    steps: [
      "Open the visual editor on the staging storefront (`?edit=true`) as a tenant admin.",
      "In the canvas toolbar, change Locale, then Audience, then Revision.",
    ],
    expected:
      "Each change reloads once and the selectors keep the chosen values; no `previewAudience`/`locale` appears in the URL, and the preview tab renders the chosen locale/audience.",
  },
  {
    id: "D1.2",
    title: "The context survives an internal link",
    steps: [
      "With the audience set to a bound audience, open the preview tab and click an internal link.",
    ],
    expected:
      "The next page still renders the audience variant: the context is in the cookie, not in the query string.",
  },
  {
    id: "D2.1",
    title: "Share for review creates a link, and the reviewer needs no session",
    steps: [
      "In the editor toolbar click “Share for review” (the workspace must have an open changeset).",
      "Copy the link and open it in a private window.",
    ],
    expected:
      "A review page opens with the page link, the changeset and Approve / Request changes. No login screen, no redirect.",
  },
  {
    id: "D2.2",
    title: "Approval is recorded, and a republish makes it stale",
    steps: [
      "As the reviewer, click “Approve this version”.",
      "Back in the editor, click “Refresh status”.",
      "Re-publish the changeset to preview, then refresh the status again.",
    ],
    expected:
      "Pending → Approved; after the republish the status reads approved-but-stale, and the review page shows the stale warning.",
  },
  {
    id: "D2.3",
    title: "A revoked link 404s and an expired one 410s",
    steps: [
      "Revoke the share row (set `revokedAt`) or create a link with `expiresInDays: 1` and open it after expiry.",
    ],
    expected:
      "404 “no longer available” for revoked; 410 “expired” for expired; neither redirects to login.",
  },
];

async function probe(base, path, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(new URL(path, base), {
      redirect: "manual",
      signal: controller.signal,
      ...init,
    });
    const location = response.headers.get("location") ?? "";
    const body = await response.text();
    return { status: response.status, location, body: body.slice(0, 400) };
  } catch (error) {
    return { status: 0, location: "", body: "", error: String(error) };
  } finally {
    clearTimeout(timer);
  }
}

function check(id, description, passed, detail) {
  return { id, description, passed, detail };
}

async function runProbes(options) {
  const { base, site, timeoutMs } = options;
  const results = [];

  results.push(
    check(
      "session-anonymous",
      "GET /api/preview/session without a cookie answers 200 {active:false} (no login redirect)",
      false,
      "skipped",
    ),
  );
  const session = await probe(base, "/api/preview/session", {}, timeoutMs);
  results[results.length - 1] = check(
    "session-anonymous",
    "GET /api/preview/session without a cookie answers 200 {active:false} (no login redirect)",
    session.status === 200 && session.body.includes('"active":false') && !session.location,
    `status ${session.status}${session.location ? ` → ${session.location}` : ""}`,
  );

  if (site) {
    const anonymous = await probe(
      base,
      `/api/edge/schema/${encodeURIComponent(site)}?url=%2F&previewAudience=preview-check`,
      {},
      timeoutMs,
    );
    results.push(
      check(
        "anonymous-audience-preview",
        "S4.4 — an anonymous audience preview is refused with 403 and no login redirect",
        anonymous.status === 403 && !anonymous.location,
        `status ${anonymous.status}${anonymous.location ? ` → ${anonymous.location}` : ""}`,
      ),
    );
  } else {
    results.push(
      check(
        "anonymous-audience-preview",
        "S4.4 — an anonymous audience preview is refused with 403 and no login redirect",
        false,
        "skipped: pass --site=<siteId> to probe it",
      ),
    );
  }

  const crossSiteExit = await probe(
    base,
    "/api/preview/exit",
    { method: "POST", headers: { "sec-fetch-site": "cross-site" } },
    timeoutMs,
  );
  results.push(
    check(
      "cross-site-exit-refused",
      "S4.5 guard — a cross-site POST to /api/preview/exit is refused by the edge (403)",
      crossSiteExit.status === 403,
      `status ${crossSiteExit.status}` +
        (crossSiteExit.status === 200
          ? " — this host is not going through the edge worker, so the guard cannot be probed here"
          : ""),
    ),
  );

  for (const [id, token] of [
    ["invalid-review-link", "not-a-token"],
    ["empty-review-link", "."],
  ]) {
    const response = await probe(base, `/api/preview/share/${token}`, {}, timeoutMs);
    results.push(
      check(
        id,
        `A bad review link (${token}) answers 404 and never redirects to a login page`,
        response.status === 404 && !response.location.toLowerCase().includes("/login"),
        `status ${response.status}${response.location ? ` → ${response.location}` : ""}`,
      ),
    );
  }

  return results;
}

function renderReport(options, probes) {
  const lines = [];
  const stamp = new Date().toISOString();
  lines.push(`# Preview staging checks — ${stamp}`, "");
  lines.push(`Base: \`${options.base}\`  ·  Site: \`${options.site ?? "not given"}\``, "");
  lines.push("## Automated probes", "");
  lines.push("| Probe | Result | Detail |", "|---|---|---|");
  for (const result of probes) {
    lines.push(
      `| ${result.description} | ${result.passed ? "PASS" : "FAIL"} | ${result.detail.replaceAll("|", "\\|")} |`,
    );
  }
  lines.push("", "## S4 — RFC-PREVIEW-002, five checks", "");
  for (const item of S4_CHECKS) {
    lines.push(`- [ ] **${item.id} ${item.title}**`);
    for (const step of item.steps) lines.push(`  - ${step}`);
    lines.push(`  - Expected: ${item.expected}`);
  }
  lines.push("", "## View context and review links (D1/D2)", "");
  for (const item of VIEW_CONTEXT_CHECKS) {
    lines.push(`- [ ] **${item.id} ${item.title}**`);
    for (const step of item.steps) lines.push(`  - ${step}`);
    lines.push(`  - Expected: ${item.expected}`);
  }
  lines.push(
    "",
    "## S5 — recorded trigger, not run",
    "",
    "Server-side default filtering of preview rows in analytics reads is **gated** (RFC-PREVIEW-002 S5: `D6`).",
    "Its trigger — any one of: a report or dashboard found counting preview rows; a tenant using preview in",
    "production; preview volume non-trivial in staging analytics — has not been observed. It changes historical",
    "numbers' comparability, so it stays unstarted until a trigger fires. This script does not check it.",
    "",
  );
  return lines.join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      "usage: node scripts/preview-staging-checks.mjs --base=<url> [--site=<siteId>] [--json] [--out=<file>] [--timeout=ms]",
    );
    return;
  }
  if (!options.base) {
    console.error("--base=<url> is required (e.g. --base=http://yogastore.localhost:5173)");
    process.exitCode = 2;
    return;
  }

  const probes = await runProbes(options);
  const report = renderReport(options, probes);
  if (options.out) writeFileSync(options.out, report);

  if (options.json) {
    console.log(JSON.stringify({ base: options.base, site: options.site, probes }, null, 2));
  } else {
    console.log(report);
  }

  const failed = probes.filter((result) => !result.passed);
  if (failed.length > 0) {
    console.error(
      `\n${failed.length} probe(s) failed: ${failed.map((item) => item.id).join(", ")}`,
    );
    process.exitCode = 1;
  }
}

await main();
