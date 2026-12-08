import { ConflictError } from "../../kernel/errors/domain-error";
import type { Guard } from "./ports";

/**
 * The **guard registry** — the named predicates a machine definition references by name, extracted from
 * `transition-computer.ts` (RFC-WORKFLOW-006 §7 step 6.0, L30 round 2's P1-8).
 *
 * The guards are the **vertical's rules**, not the XState path: `commerce.payment.matches-checkout` is the predicate that
 * decides whether a payment matches its checkout, and the document computer's declared equivalence is the migration's
 * approximation of it. Deleting the transition computer must not delete the ability to register the predicate — the
 * deletion order said the registry "stays alive", so it lives in its own module now instead of inside the file step 6.1
 * deletes.
 *
 * ### Two different idempotence questions (round 2, P1-5 and P1-6)
 *
 * 1. **A name may be claimed once** (`registerGuard`): two *different* functions under one name would silently change every
 *    machine referencing it, so the second registration throws (VER-05). That rule stays.
 * 2. **A composition path may be entered twice** (`ensureGuards`, and the domain's default): boot re-entry — a second
 *    `createMachineDomain` in one process, a test that builds the app twice — must not fail spuriously. `ensureGuards`
 *    therefore **skips names already registered** (logging once), rather than re-registering fresh closures that the
 *    VER-05 rule would then refuse.
 * 3. **Supplying guards must not unregister the vertical's** (P1-6): `ensureGuards` **merges** — the computed set is
 *    `{...contribution guards, ...overrides}`, so a caller adding a guard for a second vertical or a test cannot silently
 *    remove commerce's (which was how the P0 happened the first time).
 */
const guards = new Map<string, Guard>();

/**
 * A guard name may be claimed once.
 *
 * The map was last-write-wins, so two verticals defining `ownsInstance` left the second one's rule in place for every
 * machine — with no diagnostic at registration and no way to tell which ran (VER-05).
 */
export function registerGuard(name: string, guard: Guard): void {
  const existing = guards.get(name);
  // The same function registered twice is bootstrap (or a test) running twice; a *different* guard claiming the name is
  // the collision that used to silently change every machine referencing it (VER-05).
  if (existing) {
    if (existing === guard) return;
    throw new ConflictError(
      `machine guard "${name}" is already registered; refusing to overwrite it (each guard name must be unique)`,
    );
  }
  guards.set(name, guard);
}

/** Is this name already claimed? The question `ensureGuards` asks before registering a fresh closure. */
export function isGuardRegistered(name: string): boolean {
  return guards.has(name);
}

/** The predicate for a name, or `undefined` — the computers treat absent as **false** (fail closed, never open). */
export function registeredGuard(name: string): Guard | undefined {
  return guards.get(name);
}

/** Every registered name, sorted — evidence for a ledger or a boot log. */
export function registeredGuardNames(): string[] {
  return [...guards.keys()].sort();
}

/**
 * Register every guard a contribution declares, **idempotently**, without removing anything already there.
 *
 * This is what `createMachineDomain` calls. The merge is shallow and by name on purpose: the keys are guard names, and a
 * later contribution overriding an earlier one's predicate *by the same name* is the VER-05 collision the registry refuses
 * at the `registerGuard` level — here the first registration wins and the skip is reported, so a boot cannot be broken by
 * one contributor writing over another's rule by accident.
 *
 * `onSkip` is called once per name that was already claimed, so the caller can log it (a silent skip is how the P0 hid).
 */
export function ensureGuards(
  guardsToRegister: Record<string, Guard> | undefined,
  onSkip: (name: string, reason: "already-registered" | "different-predicate") => void = () =>
    undefined,
): void {
  for (const [name, guard] of Object.entries(guardsToRegister ?? {})) {
    const existing = guards.get(name);
    if (existing) {
      onSkip(name, existing === guard ? "already-registered" : "different-predicate");
      continue;
    }
    registerGuard(name, guard);
  }
}
