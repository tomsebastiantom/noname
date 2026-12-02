import { ValidationError } from "../../kernel/errors/domain-error";
import type { TenantAuthConfig } from "../documents/ports";

export function assertPasswordResetEnabled(auth: TenantAuthConfig): void {
  if (!auth.allowPassword || auth.allowPasswordReset === false) {
    throw new ValidationError("passwordReset", "Password reset is not enabled for this store");
  }
}
