/**
 * Where an invite set-password link lands after the invitee chooses a password (RFC D5/D8).
 *
 * First-admin and Team invite links carry `redirect=%2Fadmin` so the existing `/login` reset view and
 * `safeRedirect` land the person on the tenant dashboard; Forgot-password links carry no redirect because
 * customer accounts must not be forced into the admin console. Kept in a dependency-free module so the auth
 * barrel, the provisioning invite path and the composition root share one literal without pulling the
 * ZITADEL adapter into every barrel consumer.
 */
export const SET_PASSWORD_INVITE_REDIRECT = "/admin";
