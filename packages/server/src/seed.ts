// Stable import surface for packages/seeding — do not deep-import server domain internals from seed profiles.

export { loginWithCredentials } from "./domains/auth/adapters/zitadel/client";
export { findUserIdByEmail, registerHumanUser } from "./domains/auth/adapters/zitadel/users";
export { upsertUserProjectRoles, upsertUserTeamRole } from "./kernel/auth/zitadel/authorizations";
