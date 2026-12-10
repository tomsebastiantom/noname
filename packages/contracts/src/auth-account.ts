import { z } from "zod";

/**
 * The sign-in and account flows (CON-01): password login with its MFA branch, password reset, registration and TOTP enrolment.
 *
 * The login answer is deliberately a *union of two shapes in one object*: a completed sign-in carries `accessToken`, and an MFA challenge carries `sessionId`/
 * `sessionToken`/`authRequestId` instead. Keeping both optional mirrors what the server sends at each stage, and lets the client branch on `mfaRequired` as it already does.
 */
export const loginResultSchema = z.object({
  accessToken: z.string().optional(),
  expiresIn: z.number().int().positive().optional(),
  mfaRequired: z.boolean().optional(),
  sessionId: z.string().optional(),
  sessionToken: z.string().optional(),
  authRequestId: z.string().optional(),
  email: z.string().nullable().optional(),
  displayName: z.string().nullable().optional(),
});

/** The completed half of the same flow: an access token and who it belongs to. */
export const sessionTokensSchema = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int().positive().default(3600),
  email: z.string().nullable().optional(),
  displayName: z.string().nullable().optional(),
});

/**
 * The deployment artifact `pnpm init:zitadel` writes and the browser loads (`/oidc.json`). Not an API route — a file — but it is read by code that needs a checked shape,
 * and a missing `clientId` used to be discovered only by a falsy check after the read.
 */
export const oidcConfigSchema = z.object({
  issuer: z.string(),
  clientId: z.string(),
  redirectUri: z.string(),
});

/** Where an IdP sign-in is sent: the provider's authorize URL, already carrying the tenant's state. */
export const idpStartSchema = z.object({ authorizeUrl: z.string() });

/** What the sign-in page and the auth settings panel read: the resolved providers and the policy switches. */
export const authConfigSchema = z.object({
  providers: z.array(z.string()).optional(),
  allowPassword: z.boolean(),
  allowSignUp: z.boolean(),
  allowPasswordReset: z.boolean(),
  requireMfaForAdmin: z.boolean().optional(),
  /**
   * The tenant avatar exposure policy (L60, RFC D11). Optional on the wire so an older server that has not shipped the
   * field still parses; the panel treats absence as `team`, the same default the server applies.
   */
  avatarVisibility: z.enum(["team", "public"]).optional(),
  providerLabels: z.record(z.string(), z.string()).optional(),
  providerIconAssets: z.record(z.string(), z.object({ documentId: z.string() })).optional(),
});

/** A TOTP enrolment: the provisioning URI and the shared secret. */
export const totpEnrollmentSchema = z.object({ uri: z.string(), secret: z.string() });

export const authAccountRouteTable = {
  passwordResetRequest: {
    method: "POST",
    path: "/api/auth/:orgId/password-reset/request",
    response: z.object({}),
  },
  passwordResetConfirm: {
    method: "POST",
    path: "/api/auth/:orgId/password-reset/confirm",
    response: z.object({}),
  },
  register: { method: "POST", path: "/api/auth/:orgId/register", response: z.object({}) },
  login: { method: "POST", path: "/api/auth/:orgId/login", response: loginResultSchema },
  idpStart: {
    method: "GET",
    path: "/api/auth/:orgId/idp/:provider/start",
    response: idpStartSchema,
  },
  callback: { method: "POST", path: "/api/auth/:orgId/callback", response: sessionTokensSchema },
  config: { method: "GET", path: "/api/auth/:orgId/config", response: authConfigSchema },
  updateConfig: { method: "PUT", path: "/api/auth/:orgId/config", response: authConfigSchema },
  mfaVerify: {
    method: "POST",
    path: "/api/auth/:orgId/mfa/verify",
    response: sessionTokensSchema,
  },
  totpRegister: {
    method: "POST",
    path: "/api/auth/:orgId/mfa/totp/register",
    response: totpEnrollmentSchema,
  },
  totpConfirm: {
    method: "POST",
    path: "/api/auth/:orgId/mfa/totp/confirm",
    response: z.object({}),
  },
} as const;

/** Fill an account-flow path's parameters, encoding each. */
export function authAccountPath(route: { path: string }, orgId: string): string {
  return route.path.replace(":orgId", encodeURIComponent(orgId));
}

export type LoginResultDto = z.infer<typeof loginResultSchema>;
export type TotpEnrollmentDto = z.infer<typeof totpEnrollmentSchema>;
