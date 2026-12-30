import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import type { FlagStatus } from "../ports";

/**
 * The flag status is the serving switch and lifecycle in one:
 * active = On (evaluate normally), inactive = Off (serve offValue and ignore targeting/scope),
 * archived = retired (not evaluated; callers use their own fallback).
 */
export function isOnStatus(status: FlagStatus): boolean {
  return status === "active";
}

/** The statuses the serving roster loads; one list reused by the in-memory and SQL filters. */
export const SERVING_STATUSES: readonly FlagStatus[] = ["active", "inactive"];

/** A flag is served (evaluated, with its off value while Off) until it is archived. */
export function isServingStatus(status: FlagStatus): boolean {
  return SERVING_STATUSES.includes(status);
}

export function assertFlagArchivable(status: FlagStatus, flagId?: string): void {
  if (status === "active") {
    throw new ConflictError("Turn the flag off before archiving it", {
      ...(flagId ? { flagId } : {}),
      status,
    });
  }
}

export function assertFlagUnarchivable(status: FlagStatus, flagId?: string): void {
  if (status !== "archived") {
    throw new ConflictError("Only an archived flag can be unarchived", {
      ...(flagId ? { flagId } : {}),
      status,
    });
  }
}

/** Archiving is never an ordinary status update; only the dedicated transition may set it. */
export function assertFlagStatusUpdate(status: string | undefined): void {
  if (status === "archived") {
    throw new ValidationError(
      "status",
      "Archiving is a separate action; turn the flag off and then archive it",
    );
  }
  if (status !== undefined && status !== "active" && status !== "inactive") {
    throw new ValidationError("status", "Flag status must be active or inactive");
  }
}
