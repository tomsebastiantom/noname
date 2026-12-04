/**
 * Prove the auth-provider secret migration's final state (SRV-ID-04, step 6 of §E).
 *
 * Four checks, each printing PASS, FAIL or SKIP with the reason:
 *   1. no `auth_provider` document holds a secret in its data column;
 *   2. every such document that has a `secretRef` has the secret in the store;
 *   3. no historical `document_ops` payload for those documents holds a secret;
 *   4. the provider the entry describes still resolves — reported as SKIP unless a deployed store answered check 2, because a login round-trip needs a real provider.
 *
 * Exit code 1 if any check FAILs. SKIP is not a failure: a tenant with only built-in providers legitimately has nothing to move, and a deployment without a writable store
 * legitimately cannot answer check 2 — but both are printed, so nobody can read "exit 0" as "everything verified".
 */
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { createSecretStore } from "../src/composition/secrets";
import {
  AUTH_PROVIDER_CONTENT_TYPE,
  parseAuthProviderDisplayData,
  resolveAuthProviderSecret,
} from "../src/domains/documents/content-types/auth-provider/content";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const envFile = resolve(repoRoot, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && !line.trimStart().startsWith("#")) {
      const key = line.slice(0, at).trim();
      if (!process.env[key]) process.env[key] = line.slice(at + 1).trim();
    }
  }
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

type Verdict = "PASS" | "FAIL" | "SKIP";
const results: Array<{ check: string; verdict: Verdict; detail: string }> = [];
const record = (check: string, verdict: Verdict, detail: string) => {
  results.push({ check, verdict, detail });
  console.log(`${verdict.padEnd(4)} ${check} — ${detail}`);
};

const { store, writable } = createSecretStore();
const sql = postgres(databaseUrl, { max: 1 });
try {
  const docs = await sql`
    select id, org_id as "orgId", data
    from documents
    where type = ${AUTH_PROVIDER_CONTENT_TYPE}
    order by id
  `;

  // 1. No secret in the data column.
  const withInlineSecret = docs.filter((row) =>
    ["client_secret", "clientSecret", "private_key", "privateKey"].some(
      (field) => (row.data as Record<string, unknown> | null)?.[field],
    ),
  );
  record(
    "no inline secret in documents",
    withInlineSecret.length === 0 ? "PASS" : "FAIL",
    withInlineSecret.length === 0
      ? `${docs.length} auth-provider rows, none carries a secret`
      : `${withInlineSecret.length} row(s) still carry a secret: ${withInlineSecret.map((row) => row.id).join(", ")}`,
  );

  // 2. Every secretRef resolves through the store.
  const withRef = docs.filter((row) => (row.data as Record<string, unknown> | null)?.secretRef);
  if (!writable) {
    record(
      "secretRef resolves through the store",
      "SKIP",
      "no writable store configured (Vault unset), so a stored secret cannot be read here",
    );
  } else if (withRef.length === 0) {
    record(
      "secretRef resolves through the store",
      "SKIP",
      "no row carries a secretRef — nothing to resolve",
    );
  } else {
    const unresolved: string[] = [];
    for (const row of withRef) {
      const resolved = await resolveAuthProviderSecret(
        row.orgId as string,
        row.data as Record<string, unknown>,
        store,
      );
      if (!resolved || resolved.source !== "store") unresolved.push(row.id as string);
    }
    record(
      "secretRef resolves through the store",
      unresolved.length === 0 ? "PASS" : "FAIL",
      unresolved.length === 0
        ? `${withRef.length} ref(s) resolved`
        : `unresolved: ${unresolved.join(", ")}`,
    );
  }

  // 3. No historical op payload carries a secret.
  const ops = await sql`
    select count(*)::int as count
    from document_ops o
    join documents d on d.id = o.document_id
    where d.type = ${AUTH_PROVIDER_CONTENT_TYPE}
      and o.payload::text ~ '(client_secret|clientSecret|private_key|privateKey)'
  `;
  const opsWithSecret = ops[0]?.count ?? 0;
  record(
    "no secret in op history",
    opsWithSecret === 0 ? "PASS" : "FAIL",
    opsWithSecret === 0
      ? "no auth-provider op payload matches a secret key"
      : `${opsWithSecret} op row(s) still match a secret key`,
  );

  // 4. The provider is still describable — the closest a script can get to the login round-trip without a browser and a live IdP.
  const describable = docs.filter((row) =>
    parseAuthProviderDisplayData(row.data as Record<string, unknown>),
  );
  record(
    "provider entries still parse",
    describable.length === docs.length ? "PASS" : "FAIL",
    `${describable.length} of ${docs.length} entries parse`,
  );
  record(
    "login round-trip",
    "SKIP",
    "requires a custom provider with a stored secret and a real IdP — not available in this environment; recorded as outstanding rather than claimed",
  );
} finally {
  await sql.end({ timeout: 5 });
}

const failed = results.filter((entry) => entry.verdict === "FAIL");
const skipped = results.filter((entry) => entry.verdict === "SKIP");
console.log(
  `\n${results.length - failed.length - skipped.length} passed, ${skipped.length} skipped, ${failed.length} failed`,
);
if (failed.length > 0) process.exit(1);
