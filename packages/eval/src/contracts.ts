import { isKnownPermission, isPlatformRole } from "@noname/auth";
import { type ActionContract, actionContracts } from "@noname/catalog";
import { registerAllVerticalManifests } from "@noname/verticals/manifests";

/**
 * Contract validation for the audience model.
 *
 * Runs at import time: an action without an audience, or with a role that does not exist, must fail the build
 * rather than become a runtime skip. A skipped check must mean “data unavailable”, never “contract forgot to
 * declare who it is for”.
 *
 * The vocabulary is the same one the server registers at boot (VER-03 item 7): a vertical's permission is a
 * known name because its manifest is registered here, so a contract naming `commerce:orders_view` is valid
 * while a typo or a stale literal stays an "unknown permission" failure. The list is shared
 * (`@noname/verticals/manifests`), not a third copy, so a vertical missing from the eval's vocabulary is the
 * same defect as one missing from the origin's or the edge's (D-001c).
 */
export function validateActionContracts(contracts: Record<string, ActionContract>): void {
  registerAllVerticalManifests();
  const problems: string[] = [];

  for (const [action, contract] of Object.entries(contracts)) {
    // A permission is part of the vocabulary, not a free-form string: a typo used to compile and surface later as a
    // capability mismatch instead of a vocabulary error (AUTH-08).
    if (typeof contract.permission !== "string" || !isKnownPermission(contract.permission)) {
      problems.push(`"${action}": unknown permission "${String(contract.permission)}"`);
    }

    if (!Array.isArray(contract.audience) || contract.audience.length === 0) {
      problems.push(`"${action}": audience is required`);
      continue;
    }

    const seen = new Set<string>();
    for (const role of contract.audience) {
      if (!isPlatformRole(role)) {
        problems.push(`"${action}": unknown audience role "${role}"`);
        continue;
      }
      if (seen.has(role)) problems.push(`"${action}": duplicate audience role "${role}"`);
      seen.add(role);
    }
  }

  if (problems.length > 0) {
    throw new Error(`invalid action contracts: ${problems.join("; ")}`);
  }
}

validateActionContracts(actionContracts);
