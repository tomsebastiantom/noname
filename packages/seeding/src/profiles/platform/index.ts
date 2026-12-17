import { HOME_LAYOUT_KEY } from "@noname/layout-defaults";
/**
 * Seeds a minimal platform demo: published layouts, admin UI, team users, Keto scope.
 * Run with API server up: pnpm seed:demo
 * Requires: pnpm init:zitadel (sets ZITADEL org id as org_id)
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { signHmacIdentity } from "@noname/auth";
import {
  agentTaskCompleteEmailSpec,
  formConfirmationEmailSpec,
  formSubmittedEmailSpec,
  NOTIFICATION_TRIGGERS,
  welcomeEmailSpec,
} from "@noname/fixtures/notifications";
import { config as loadEnv } from "dotenv";
import {
  findUserIdByEmail,
  loginWithCredentials,
  registerHumanUser,
  upsertUserProjectRoles,
} from "../../../../server/src/seed";
import { ensure } from "../../ensure";
import { existingIconDocumentId } from "../../idempotency";
import { SEED_API_BASE as API_BASE, resolveSeedIdentity } from "../../identity";
import type { SeedContext } from "../../index";
import { schemaDrifted } from "../../schema-digest";
import { upsertPublished } from "../../upsert-published";
import {
  authProviderContentType,
  editorPrefsContentType,
  notificationEmailContentType,
  pageContentType,
} from "./demo-content-types";
import { demoSpec } from "./demo-spec";
import { DEMO_ADMIN_ROLE_KEYS, seedDemoTeamAndScope, subFromAccessToken } from "./demo-users";
import { seedOrgEditorAccess } from "./keto-tuples";
import {
  type SeededWorkflowDocument,
  seedWelcomeSeries,
  WELCOME_SERIES_NAME,
} from "./workflow-flow";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, "../../../../..");

/** Re-read .env on each seed run (picks up init:zitadel without restarting this process). */
function reloadSeedEnv(): void {
  loadEnv({ path: join(repoRoot, ".env"), override: true });
}

/**
 * The tenant this seed writes to (SEED-06).
 *
 * A function over `identity.ts` rather than a module-scope `let`: the seeder is a single-tenant process, so the org is process identity — there is nothing for a mutable
 * shadow to hold that the resolved identity does not already say, and a shadow is how one tenant got checked while another was written.
 */
function demoOrgId(): string {
  return resolveSeedIdentity().orgId;
}

let seedAdminToken: string | null = null;

async function orgHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-org-id": demoOrgId(),
  };
  const userId = process.env.ZITADEL_DEMO_ADMIN_EMAIL?.trim() ?? "admin@zitadel.localhost";
  const secret = process.env.WORKER_SERVER_SECRET?.trim();
  // Timestamped signature: the API rejects an identity without a current issue time (WRK-04).
  if (secret)
    Object.assign(
      headers,
      await signHmacIdentity({ orgId: demoOrgId(), userId, role: "admin" }, secret),
    );
  if (seedAdminToken) {
    headers.Authorization = `Bearer ${seedAdminToken}`;
  }
  return headers;
}

async function ensureDemoAdminRole(): Promise<void> {
  const projectId = process.env.ZITADEL_PROJECT_ID?.trim();
  if (!projectId) {
    console.warn("ZITADEL_PROJECT_ID not set — skip admin role grant (run pnpm init:zitadel)");
    return;
  }

  const adminEmail = process.env.ZITADEL_DEMO_ADMIN_EMAIL?.trim() ?? "admin@zitadel.localhost";
  const adminPassword = process.env.ZITADEL_DEMO_ADMIN_PASSWORD?.trim() ?? "NonameAdmin1!";

  let userId = await findUserIdByEmail(demoOrgId(), adminEmail);
  if (!userId) {
    // The first-instance admin's username follows the Zitadel issuer domain. On a remote/LAN issuer that is an IP
    // address (e.g. admin@zitadel.192.168.2.16), which the API's email validation rejects at login. Seed a stable
    // demo admin instead; the local Rancher issuer produces the same email and this path is a no-op there.
    const created = await registerHumanUser(demoOrgId(), {
      email: adminEmail,
      password: adminPassword,
      givenName: "ZITADEL",
      familyName: "Admin",
    });
    userId = created.userId;
    console.log(`Created demo admin user ${adminEmail}`);
  }

  await upsertUserProjectRoles(demoOrgId(), projectId, userId, DEMO_ADMIN_ROLE_KEYS);
  console.log(`Granted ${DEMO_ADMIN_ROLE_KEYS.join(" + ")} to ${adminEmail}`);
}

async function obtainSeedAdminToken(): Promise<void> {
  const clientId = process.env.ZITADEL_CLIENT_ID?.trim();
  if (!clientId) {
    console.warn(
      "ZITADEL_CLIENT_ID not set — seed mutations need admin JWT (run pnpm init:zitadel)",
    );
    return;
  }

  const email = process.env.ZITADEL_DEMO_ADMIN_EMAIL?.trim() ?? "admin@zitadel.localhost";
  const password = process.env.ZITADEL_DEMO_ADMIN_PASSWORD?.trim() ?? "NonameAdmin1!";
  const redirectUri =
    process.env.ZITADEL_REDIRECT_URI?.trim() ?? "http://localhost:5173/auth/callback";

  try {
    const result = await loginWithCredentials({
      orgId: demoOrgId(),
      email,
      password,
      clientId,
      redirectUri,
      codeVerifier: randomBytes(32).toString("base64url"),
    });
    if (result.status !== "success") {
      console.warn(
        "Seed admin login requires MFA — complete MFA manually or disable for seed user",
      );
      return;
    }
    seedAdminToken = result.accessToken;
    console.log(`Seed admin JWT obtained for ${email}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`Could not obtain seed admin JWT: ${message}`);
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  // A request that never completes must fail, not hang: an unbounded fetch is how the seeder "ran forever" instead of reporting the layout that never rendered
  // (SRV-CM-03). The bound is generous because publishing layouts is slow, but it is finite and the error names the call.
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: await orgHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  }).catch((cause) => {
    throw new Error(`${method} ${path} did not answer within 120000ms: ${String(cause)}`);
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

interface LayoutRow {
  id: string;
  key: string;
  status: string;
}

async function upsertLayout(
  templateName: string,
  spec: Record<string, unknown>,
  options?: {
    skipIfExists?: boolean;
    renderAs?: "standalone" | "shell" | "panel" | "editor";
    shellRef?: string;
  },
): Promise<void> {
  const meta: Record<string, unknown> = {};
  if (options?.renderAs) meta.renderAs = options.renderAs;
  if (options?.shellRef) meta.shellRef = options.shellRef;

  // SEED-05: the find/create/update/publish order lives in one helper; this caller only names its matcher and paths.
  const result = await upsertPublished<LayoutRow>(api, {
    listPath: `/api/documents/layout?segment=default&templateName=${templateName}`,
    listPage: true,
    match: (row) => row.key === templateName,
    createPath: "/api/documents/layout",
    createBody: { templateName, segment: "default", spec, ...meta },
    updatePath: (id) => `/api/documents/layout/${id}`,
    updateBody: { spec, ...meta },
    publishPath: (id) => `/api/documents/layout/${id}/publish`,
    label: `${templateName} layout`,
    ...(options?.skipIfExists ? { skipIfExists: true } : {}),
  });
  console.log(
    result.created
      ? `${templateName} layout created and published.`
      : result.published
        ? `${templateName} layout updated.`
        : `${templateName} layout already published — skipping create.`,
  );
}

async function ensureDemoFlag(): Promise<void> {
  const result = await upsertPublished<{ id: string; key?: string; status?: string }>(api, {
    listPath: "/api/flags",
    listPage: true,
    match: (row) => row.key === "show_summer_sale",
    createPath: "/api/flags",
    createBody: {
      key: "show_summer_sale",
      type: "boolean",
      description: "Show summer sale banner on storefront home",
      defaultValue: true,
    },
    label: "show_summer_sale flag",
  });
  console.log(
    result.created
      ? "show_summer_sale flag created."
      : "show_summer_sale flag already exists — skipping create.",
  );
}

async function syncKetoOrgEditorAccess(): Promise<void> {
  if (!seedAdminToken) return;
  const adminSub = subFromAccessToken(seedAdminToken);
  if (!adminSub) return;

  try {
    await seedOrgEditorAccess({
      orgId: demoOrgId(),
      editorSubs: [adminSub],
      orgHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`Keto org editor seed failed: ${message}`);
    console.warn("Start Keto: podman compose up -d keto");
  }
}

async function runPlatformSeed(context: SeedContext) {
  reloadSeedEnv();
  const identity = resolveSeedIdentity();
  const storeSlug = context.storeSlug?.trim() || identity.storeSlug;

  if (!demoOrgId()) {
    throw new Error("ZITADEL_DEMO_ORG_ID is empty — run: pnpm init:zitadel");
  }

  console.log(`Seeding demo org ${demoOrgId()} via ${API_BASE} ...`);

  let health: Response;
  try {
    health = await fetch(`${API_BASE}/health`);
  } catch (cause) {
    // Surface the underlying cause: "not reachable" alone sends the reader looking at the wrong thing when the
    // real failure is a timeout or a refused connection on a host they did not expect.
    const detail = (cause as { cause?: unknown })?.cause ?? cause;
    throw new Error(
      `API server not reachable at ${API_BASE} — start with: pnpm dev (${String(detail)})`,
    );
  }
  if (!health.ok) {
    throw new Error(`API server not healthy at ${API_BASE} — start with: pnpm dev`);
  }

  await ensureDemoAdminRole();
  await obtainSeedAdminToken();

  await ensureDemoFlag();

  await api("PUT", "/api/documents/tenant_settings/default", {
    slug: storeSlug,
    locales: ["en-US"],
    defaultLocale: "en-US",
  });

  const googleIdpId = process.env.ZITADEL_GOOGLE_IDP_ID?.trim();

  // Extensions are their own install records now (EXT-04): the settings endpoint rejects the field, and enabling/disabling goes through
  // POST /api/catalog/extensions/:name/enable|disable. Writing it here failed the whole platform seed with a 400.

  // Only tenant-owned layouts are seeded. Product chrome (admin shell/panels, login, no_access)
  // resolves from @noname/layout-defaults and must never be written into an org — a re-seed would
  // otherwise recreate the copies the reset removed.
  await upsertLayout(HOME_LAYOUT_KEY, demoSpec, { renderAs: "standalone" });
  console.log(
    `  Layout:  home ← platform demo (precedence 2/3; commerce will own it if seeded next)`,
  );

  // Login is shared product UI; the demo's branding is settings data, not a layout copy.
  await api("PUT", "/api/documents/tenant_settings/default", {
    branding: {
      displayName: "Noname",
      brandSubtitle: "Platform demo",
      logoUrl: null,
      footerText: null,
    },
    auth: { login: { layout: "centered", title: "Welcome back", subtitle: null } },
  });

  await ensurePageContentType();
  await ensureEditorPrefsContentType();
  await ensureNotificationEmailContentType();
  await ensureAuthProviderContentType();
  await ensureBuiltinAuthProviders({ googleEnabled: Boolean(googleIdpId) });
  await ensureNotificationEmailTemplates();
  if (googleIdpId) {
    await api("PUT", "/api/documents/tenant_settings/default", {
      auth: {
        idpIds: { google: googleIdpId },
        allowPassword: true,
      },
    });
    console.log("Auth config: Google IdP id stored in tenant_settings for demo org.");
  }
  const pageContentId = await ensureDemoPageEntry();
  await ensurePageRouting(pageContentId);
  await ensureDemoForm();
  await ensureWorkflowFlow();

  const { data: schema } = await api<{ data: { layout: unknown } }>(
    "GET",
    `/api/edge/schema/${storeSlug}?url=${encodeURIComponent("/")}`,
  );

  if (!schema.layout) {
    throw new Error("Seed succeeded but edge schema returned no layout");
  }

  await syncKetoOrgEditorAccess();

  if (seedAdminToken) {
    const adminSub = subFromAccessToken(seedAdminToken);
    if (adminSub) {
      try {
        await seedDemoTeamAndScope({
          orgId: demoOrgId(),
          adminSub,
          storeSlug: storeSlug,
          orgHeaders,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`Demo team scope seed failed: ${message}`);
      }
    }
  }

  console.log("Demo seed complete.");
  console.log(`  Org:     ${demoOrgId()}`);
  console.log(`  Slug:    yogastore`);
  console.log(
    "  Layout:  home (tenant-owned); admin chrome, login and no_access resolve from @noname/layout-defaults",
  );
  console.log(`  Client:  http://yogastore.localhost:5173`);
  console.log(`  Login:   http://yogastore.localhost:5173/login`);
  console.log(`  Admin:   http://yogastore.localhost:5173/admin`);
  console.log(`  Content: http://yogastore.localhost:5173/admin/content`);
  console.log(`  IdPs:    http://yogastore.localhost:5173/admin/content/auth_provider`);
  console.log(`  Pages:   http://yogastore.localhost:5173/admin/pages`);
  console.log(`  Layouts: http://yogastore.localhost:5173/admin/layout`);
  console.log(`  Auth:    http://yogastore.localhost:5173/admin/settings/auth`);
  console.log(`  Access:  http://yogastore.localhost:5173/admin/settings/scope`);
  console.log(`  Team:    http://yogastore.localhost:5173/admin/users`);
}

async function ensureNotificationEmailContentType(): Promise<void> {
  await ensure<{ name: string }>({
    label: "content type",
    key: "notification_email",
    list: async () => {
      const { data } = await api<{ data: ContentTypeListData }>(
        "GET",
        "/api/documents/content-types",
      );
      return contentTypeRows(data);
    },
    identify: (type) => type.name,
    // Derived, not remembered: the schema carries no version, so the digest is what "unchanged" means.
    needsUpdate: async () => {
      const { data: typeDef } = await api<{
        data: { schema: typeof notificationEmailContentType };
      }>("GET", "/api/documents/content-types/notification_email");
      return schemaDrifted(typeDef.schema, notificationEmailContentType);
    },
    create: async () => {
      await api("POST", "/api/documents/content-types", {
        name: "notification_email",
        schema: notificationEmailContentType,
      });
    },
    update: async () => {
      await api("PUT", "/api/documents/content-types/notification_email", {
        schema: notificationEmailContentType,
      });
    },
  });
}

async function ensureNotificationEmailTemplates(): Promise<void> {
  const templates = [
    {
      template_key: "agent-task-complete",
      subject: "Agent task complete",
      spec: agentTaskCompleteEmailSpec,
      category: "operational",
    },
    {
      template_key: "welcome",
      subject: "Welcome",
      spec: welcomeEmailSpec,
      category: "transactional",
    },
    {
      // The forms fan-out alerts the operator with `notify({ trigger: NOTIFICATION_TRIGGERS.formSubmitted })`;
      // the trigger resolves to the template whose key matches, so the key is the shared constant.
      template_key: NOTIFICATION_TRIGGERS.formSubmitted,
      subject: "New form submission",
      spec: formSubmittedEmailSpec,
      category: "operational",
    },
    {
      // A form opts into this by setting settings.confirmationTrigger to the same constant.
      template_key: NOTIFICATION_TRIGGERS.formConfirmation,
      subject: "Thanks for your answer",
      spec: formConfirmationEmailSpec,
      category: "transactional",
    },
  ] as const;

  for (const template of templates) {
    // SEED-05: one procedure per template, its own matcher (the key lives inside `data` for content entries).
    const result = await upsertPublished<ContentEntryRow>(api, {
      listPath: "/api/documents/notification_email",
      listPage: true,
      match: (entry) =>
        String(entry.data.template_key ?? "")
          .trim()
          .toLowerCase() === template.template_key,
      createPath: "/api/documents/notification_email",
      createBody: template,
      updatePath: (id) => `/api/documents/notification_email/${id}`,
      updateBody: template,
      publishPath: (id) => `/api/documents/notification_email/${id}/publish`,
      publishBody: (row) => ({ locales: ["en-US"], expectedRevision: row.revision }),
      alwaysPublish: true,
      label: `notification_email/${template.template_key}`,
    });
    console.log(
      `notification_email/${template.template_key} ${result.created ? "created and published" : result.published ? "updated" : "already published"}.`,
    );
  }
}

async function ensureAuthProviderContentType(): Promise<void> {
  await ensure<{ name: string }>({
    label: "content type",
    key: "auth_provider",
    list: async () => {
      const { data } = await api<{ data: ContentTypeListData }>(
        "GET",
        "/api/documents/content-types",
      );
      return contentTypeRows(data);
    },
    identify: (type) => type.name,
    // Same rule as every other content type: the digest, not a hand-picked field list.
    needsUpdate: async () => {
      const { data: typeDef } = await api<{ data: { schema: typeof authProviderContentType } }>(
        "GET",
        "/api/documents/content-types/auth_provider",
      );
      return schemaDrifted(typeDef.schema, authProviderContentType);
    },
    create: async () => {
      await api("POST", "/api/documents/content-types", {
        name: "auth_provider",
        schema: authProviderContentType,
      });
    },
    update: async () => {
      await api("PUT", "/api/documents/content-types/auth_provider", {
        schema: authProviderContentType,
      });
    },
  });
}
interface UploadedAssetRow {
  id: string;
  key: string;
}

async function uploadIdpIcon(fileName: string): Promise<UploadedAssetRow> {
  const filePath = join(scriptDir, "assets", "idp", fileName);
  const bytes = await readFile(filePath);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "image/svg+xml" }), fileName);

  const fullHeaders = await orgHeaders();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(fullHeaders)) {
    if (k !== "Content-Type") headers[k] = v;
  }

  const res = await fetch(`${API_BASE}/api/documents/assets/upload`, {
    method: "POST",
    headers,
    body: form,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Upload ${fileName} → ${res.status}: ${text}`);
  }
  const body = (await res.json()) as { data: UploadedAssetRow };
  return body.data;
}

async function ensureBuiltinAuthProviders(options: { googleEnabled: boolean }): Promise<void> {
  const builtins = [
    { key: "google", name: "Google", file: "google.svg", enabled: options.googleEnabled },
    { key: "github", name: "GitHub", file: "github.svg", enabled: false },
    { key: "apple", name: "Apple", file: "apple.svg", enabled: false },
  ] as const;

  for (const builtin of builtins) {
    // SEED-05: the payload depends on the row that already exists — an attached icon is reused instead of re-uploaded for every run.
    const result = await upsertPublished<ContentEntryRow>(api, {
      listPath: "/api/documents/auth_provider",
      listPage: true,
      match: (entry) => String(entry.data.provider_key ?? "").toLowerCase() === builtin.key,
      createPath: "/api/documents/auth_provider",
      createBody: async (existing: ContentEntryRow | undefined) => {
        const iconId =
          existingIconDocumentId(existing?.data.icon) ?? (await uploadIdpIcon(builtin.file)).id;
        return {
          name: builtin.name,
          provider_key: builtin.key,
          enabled: builtin.enabled,
          icon: iconId ? { documentId: iconId } : undefined,
        };
      },
      updatePath: (id) => `/api/documents/auth_provider/${id}`,
      updateBody: async (existing: ContentEntryRow | undefined) => {
        const iconId =
          existingIconDocumentId(existing?.data.icon) ?? (await uploadIdpIcon(builtin.file)).id;
        return {
          name: builtin.name,
          provider_key: builtin.key,
          enabled: builtin.enabled,
          icon: iconId ? { documentId: iconId } : undefined,
        };
      },
      publishPath: (id) => `/api/documents/auth_provider/${id}/publish`,
      publishBody: (row) => ({ locales: ["en-US"], expectedRevision: row.revision }),
      alwaysPublish: true,
      label: `auth_provider/${builtin.key}`,
    });
    console.log(
      `auth_provider/${builtin.key} ${result.created ? "created and published" : result.published ? "updated" : "already published"}.`,
    );
  }
}

interface ContentEntryRow {
  id: string;
  status: string;
  revision: number;
  data: Record<string, unknown>;
}

type ContentTypeRow = { name: string; schema?: unknown };
type ContentTypeListData = { items: ContentTypeRow[]; nextCursor: string | null };

function contentTypeRows(data: ContentTypeListData): ContentTypeRow[] {
  return data.items;
}

async function ensureEditorPrefsContentType(): Promise<void> {
  await ensure<{ name: string }>({
    label: "content type",
    key: "editor_prefs",
    list: async () => {
      const { data } = await api<{ data: ContentTypeListData }>(
        "GET",
        "/api/documents/content-types",
      );
      return contentTypeRows(data);
    },
    identify: (type) => type.name,
    // Derived from the schema: the three hand-picked field checks this replaced went stale silently.
    needsUpdate: async () => {
      const { data: typeDef } = await api<{ data: { schema: typeof editorPrefsContentType } }>(
        "GET",
        "/api/documents/content-types/editor_prefs",
      );
      return schemaDrifted(typeDef.schema, editorPrefsContentType);
    },
    create: async () => {
      await api("POST", "/api/documents/content-types", {
        name: "editor_prefs",
        schema: editorPrefsContentType,
      });
    },
    update: async () => {
      await api("PUT", "/api/documents/content-types/editor_prefs", {
        schema: editorPrefsContentType,
      });
    },
  });
}
async function ensurePageContentType(): Promise<void> {
  const { data } = await api<{ data: ContentTypeListData }>("GET", "/api/documents/content-types");
  const types = contentTypeRows(data);
  const existing = types.find((t) => t.name === "page");
  if (existing) {
    // "Exists" is not "correct": a changed seed schema never reached a tenant, and there was no way to tell
    // drift from a match. Compare the schema and re-sync when it differs.
    if (!schemaDrifted(existing.schema, pageContentType)) {
      console.log("Page content type already current.");
      return;
    }
    await api("PUT", "/api/documents/content-types/page", { schema: pageContentType });
    console.log("Page content type re-synced (seed schema changed).");
    return;
  }
  await api("POST", "/api/documents/content-types", { name: "page", schema: pageContentType });
  console.log("Page content type created.");
}

async function ensureDemoPageEntry(): Promise<string> {
  const result = await upsertPublished<{ id: string; status?: string; revision: number }>(api, {
    listPath: "/api/documents/page",
    listPage: true,
    // The demo owns the page that is already live; a draft is completed rather than duplicated.
    match: (row) => row.status === "published",
    createPath: "/api/documents/page?locale=en-US",
    createBody: { title: "Welcome", body: "Edit this page in Admin → Content." },
    publishPath: (id) => `/api/documents/page/${id}/publish`,
    publishBody: (row) => ({ locales: ["en-US"], expectedRevision: row.revision }),
    alwaysPublish: true,
    label: "Demo page entry",
  });
  console.log(
    result.created
      ? `Demo page entry published (${result.id}).`
      : "Demo page entry already published.",
  );
  return result.id;
}

async function ensurePageRouting(pageContentId: string): Promise<void> {
  const body = {
    path: "/",
    locale: "en-US",
    layoutRef: HOME_LAYOUT_KEY,
    contentRef: `page:${pageContentId}`,
  };
  const { data: routePage } = await api<{
    data: { items: { id: string; data: { path: string; locale: string } }[] };
  }>("GET", "/api/documents/routes?limit=200");
  const existing = routePage.items.find(
    (route) => route.data.path === "/" && route.data.locale === "en-US",
  );
  if (existing) {
    await api("PUT", `/api/documents/routes/${existing.id}`, body);
  } else {
    await api("POST", "/api/documents/routes", body);
  }
  console.log("Page routing seeded (route / en-US → home → page content).");
}

export { runPlatformSeed };

/**
 * A1's demonstrable flow (RFC-COMMS-005 §2): `send → wait → switch on an audience`, seeded through the same API an
 * operator uses — create a workflow, save its draft, then publish it. The document and the idempotency rule live in `workflow-flow.ts`
 * so they can be tested without a server.
 *
 * The printed start command names the demo admin's subject: the `resolve` step reads audience memberships for
 * `input.userId`, and without one the step fails honestly rather than branching on an unknown person.
 */
async function ensureWorkflowFlow(): Promise<void> {
  const outcome = await seedWelcomeSeries({
    listWorkflows: async () => {
      // The management list is a cursor page; the seeder follows its own continuation to find
      // its seedKey (never by display name). This is a seed script, not a UI filtering path.
      const workflows: SeededWorkflowDocument[] = [];
      let cursor: string | null = null;
      for (;;) {
        const query: string = `limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        const response = await api<{
          data: { items: SeededWorkflowDocument[]; nextCursor: string | null };
        }>("GET", `/api/workflows?${query}`);
        const data: { items: SeededWorkflowDocument[]; nextCursor: string | null } = response.data;
        workflows.push(...data.items);
        if (!data.nextCursor) break;
        cursor = data.nextCursor;
      }
      return workflows;
    },
    createWorkflow: async (document, seedKey) => {
      const { data } = await api<{ data: SeededWorkflowDocument }>("POST", "/api/workflows", {
        document,
        ...(seedKey ? { seedKey } : {}),
      });
      return data;
    },
    saveDraft: async (workflowId, document) => {
      const { data } = await api<{ data: SeededWorkflowDocument }>(
        "PUT",
        `/api/workflows/${workflowId}/draft`,
        { document },
      );
      return data;
    },
    publishWorkflow: async (workflowId) => {
      const { data } = await api<{ data: SeededWorkflowDocument }>(
        "POST",
        `/api/workflows/${workflowId}/publish`,
      );
      return data;
    },
    log: (message) => console.log(message),
  });
  const sub = seedAdminToken ? subFromAccessToken(seedAdminToken) : null;
  const input = { to: "admin@zitadel.localhost", ...(sub ? { userId: sub } : {}) };
  console.log(`  Workflow: ${WELCOME_SERIES_NAME} v${outcome.version} (${outcome.action})`);
  console.log(
    `  Start:    POST /api/workflows/runs ${JSON.stringify({ workflowId: outcome.workflowId, input })}`,
  );
}

/**
 * One published form, so `/admin/forms` is not an empty room and `/f/<slug>` has something to render.
 *
 * Idempotent: it looks for the slug first, so re-seeding does not create copies. Publishing is what makes the form
 * reachable at the canonical URL — the revision snapshot it freezes is what submissions are checked against.
 */
const DEMO_FORM_SLUG = "contact";

async function ensureDemoForm(): Promise<void> {
  const fields = [
    { key: "name", type: "text", label: "Name", required: true },
    { key: "email", type: "email", label: "Email", required: true },
    {
      key: "topic",
      type: "select",
      label: "What is this about?",
      options: [
        { value: "classes", label: "Classes" },
        { value: "orders", label: "Orders" },
        { value: "other", label: "Something else" },
      ],
    },
    { key: "message", type: "longText", label: "Message", required: true },
    {
      key: "consent",
      type: "consent",
      label: "I agree to be contacted about this enquiry.",
      consent: { purpose: "enquiry", version: "v1" },
    },
  ];

  let existing: { id: string; slug: string; status: string } | undefined;
  let formsCursor: string | undefined;
  do {
    const query = new URLSearchParams({ limit: "200" });
    if (formsCursor) query.set("cursor", formsCursor);
    const { data: page } = await api<{
      data: { items: { id: string; slug: string; status: string }[]; nextCursor: string | null };
    }>("GET", `/api/forms?${query.toString()}`);
    existing = page.items.find((form) => form.slug === DEMO_FORM_SLUG);
    formsCursor = page.nextCursor ?? undefined;
  } while (!existing && formsCursor);

  let formId = existing?.id;
  if (formId) {
    await api("PUT", `/api/forms/${formId}`, {
      title: "Contact us",
      description: "Tell us what you need and we will get back to you.",
      fields,
      settings: {
        successMessage: "Thanks — we will be in touch.",
        confirmationTrigger: NOTIFICATION_TRIGGERS.formConfirmation,
        notifyEmails: ["ops@example.com"],
      },
    });
  } else {
    const created = await api<{ data: { id: string } }>("POST", "/api/forms", {
      title: "Contact us",
      description: "Tell us what you need and we will get back to you.",
      slug: DEMO_FORM_SLUG,
      fields,
      settings: {
        successMessage: "Thanks — we will be in touch.",
        confirmationTrigger: NOTIFICATION_TRIGGERS.formConfirmation,
        notifyEmails: ["ops@example.com"],
      },
    });
    formId = created.data.id;
  }

  // Always publish after the upsert: the fan-out reads the *frozen* revision, so a seed that only updates the draft
  // would leave the published contract with the old settings (no confirmation trigger, no operator recipients).
  await api("POST", `/api/forms/${formId}/publish`);
  console.log(`Demo form ready at /f/${DEMO_FORM_SLUG}`);
}
