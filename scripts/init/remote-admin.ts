/**
 * Remote-only demo admin bootstrap.
 *
 * The Zitadel first-instance admin username follows the issuer domain. On the LAN issuer that becomes
 * `admin@zitadel.<ip>`, an email-shaped username the API's email validation rejects at login. This script creates
 * the stable demo `admin@zitadel.localhost` account and grants its project roles. Run it after `pnpm init:zitadel`
 * and before `pnpm seed:demo:full`, which then adds the store/Keto scope. Idempotent.
 */
import "dotenv/config";
import {
  findUserIdByEmail,
  registerHumanUser,
  upsertUserProjectRoles,
} from "../../packages/server/src/seed";
import { DEMO_ADMIN_ROLE_KEYS } from "../../packages/seeding/src/profiles/platform/demo-users";

const orgId = process.env.ZITADEL_DEMO_ORG_ID?.trim();
const projectId = process.env.ZITADEL_PROJECT_ID?.trim();
const email = process.env.ZITADEL_DEMO_ADMIN_EMAIL?.trim() ?? "admin@zitadel.localhost";
const password = process.env.ZITADEL_DEMO_ADMIN_PASSWORD?.trim() ?? "NonameAdmin1!";

async function main(): Promise<void> {
  if (!orgId) throw new Error("ZITADEL_DEMO_ORG_ID is empty — run pnpm init:zitadel first");
  if (!projectId) throw new Error("ZITADEL_PROJECT_ID is empty — run pnpm init:zitadel first");

  let userId = await findUserIdByEmail(orgId, email);
  if (userId) {
    console.log(`Remote demo admin user ${email} already exists (${userId})`);
  } else {
    userId = (
      await registerHumanUser(orgId, {
        email,
        password,
        givenName: "ZITADEL",
        familyName: "Admin",
      })
    ).userId;
    console.log(`Created remote demo admin user ${email} (${userId})`);
  }

  await upsertUserProjectRoles(orgId, projectId, userId, DEMO_ADMIN_ROLE_KEYS);
  console.log(`Assigned roles ${DEMO_ADMIN_ROLE_KEYS.join(" + ")} to ${email}`);
  console.log("Next: pnpm seed:demo:full (adds the store/Keto scope and the rest of the demo).");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
