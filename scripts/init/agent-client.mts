/**
 * Idempotent ZITADEL bootstrap for the confidential agent token-exchange client (D-048).
 *
 * Creates or reuses the `noname-agent` OIDC application on `ZITADEL_PROJECT_ID` with:
 *   - basic client-secret authentication,
 *   - the authorization-code response type plus authorization-code and token-exchange grants
 *     (the shape ZITADEL v4.23.2 accepts; logout redirects and additional origins stay empty),
 *   - JWT access tokens, access + ID role assertions;
 * obtains the client secret (create response, or `GenerateClientSecret` for a reuse that has no
 * usable secret in `.env`), writes `ZITADEL_AGENT_CLIENT_ID` / `ZITADEL_AGENT_CLIENT_SECRET` to
 * the untracked `.env` atomically while preserving every other key, and enables the instance
 * `enableImpersonation` security policy.
 *
 * The client secret is written only to `.env`; it is never printed. Re-running reuses the app and
 * keeps the existing secret when `.env` already names its client id. `--rotate` forces a new
 * secret, and a missing/mismatched `.env` id automatically takes that path.
 *
 * Run (coordinator, after review/merge; needs ZITADEL_ADMIN_PAT, ZITADEL_ISSUER and
 * ZITADEL_PROJECT_ID in `.env`, or ZITADEL_ADMIN_PAT + the local login PAT):
 *
 *   pnpm init:agent
 *   pnpm init:agent -- --rotate
 *
 * `ENV_FILE` overrides the target `.env` (absolute path recommended). Never pass the secret on
 * the command line. The target must be untracked and gitignored when it is inside a work tree.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { runAgentClientBootstrap } from "./agent-client-runtime.mts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const ENV_FILE = resolve(process.env.ENV_FILE ?? join(ROOT, ".env"));
loadDotenv({ path: ENV_FILE, quiet: true });

const ISSUER = (process.env.ZITADEL_ISSUER ?? "http://localhost:8080").replace(/\/+$/, "");
const LOCAL_PAT_PATH = join(ROOT, "zitadel_keys", "login-client.pat");

function adminPat(): string {
  const pat =
    process.env.ZITADEL_ADMIN_PAT?.trim() ||
    (existsSync(LOCAL_PAT_PATH) ? readFileSync(LOCAL_PAT_PATH, "utf8").trim() : "");
  if (!pat) {
    throw new Error(
      "ZITADEL_ADMIN_PAT is required in .env (or run pnpm init:zitadel to create zitadel_keys/login-client.pat)",
    );
  }
  return pat;
}

async function main(): Promise<void> {
  const rotate = process.argv.slice(2).includes("--rotate");
  console.log(`Initializing ZITADEL agent exchange client via ${ISSUER} ...`);

  const pat = adminPat();
  const projectId = process.env.ZITADEL_PROJECT_ID?.trim();
  if (!projectId) throw new Error("ZITADEL_PROJECT_ID is empty — run pnpm init:zitadel first");

  await runAgentClientBootstrap({
    issuer: ISSUER,
    pat,
    projectId,
    envFile: ENV_FILE,
    rotate,
    log: (line) => console.log(line),
  });
}

main().catch((error: unknown) => {
  // runAgentClientBootstrap has already redacted the PAT/client secret from the message; errors
  // thrown here before that call (missing PAT/project id) contain no secret.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
