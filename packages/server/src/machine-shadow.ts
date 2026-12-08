import {
  createShadowRecorder,
  createTransitionShadow,
  type TransitionShadow,
} from "./domains/machines/transition-shadow";
import { createDocumentTransitionComputer } from "./domains/workflows/document-computer";
import {
  createMachineDocumentResolver,
  type MachineVersionMapDeps,
} from "./domains/workflows/machine-version-map";
import type { WorkflowRunStore } from "./domains/workflows/ports";
import { SHADOW_RUN_MARKER } from "./domains/workflows/ports";

/**
 * The machine→workflow **shadow**, as composition builds it (RFC-WORKFLOW-006 §7 step 4, L30 round 2, P2).
 *
 * Two reasons this is a module instead of an inline `process.env` branch in `bootstrap.ts`:
 *
 * 1. **It is testable.** The bootstrap branch is a few statements over the database handle, so nothing proved it worked —
 *    and a flag whose only test is "the string was read" is not wired. Here the dependencies are the same ports the rest of
 *    the domain uses, so a memory store exercises the real wiring: the flag on builds a shadow that computes through
 *    published documents; the flag off builds nothing.
 * 2. **The flag's spelling is a decision, not an accident.** `MACHINE_TRANSITION_SHADOW=true` used to mean "off" because only
 *    `"1"` counted; the accepted set is explicit and tested (`1`, `true`, `on`, case-insensitive; everything else is off, and
 *    an unrecognised value is reported rather than silently ignored).
 *
 * The shadow's runs are stamped ({@link SHADOW_RUN_MARKER}) so the sweep never drives them and
 * `WorkflowRunStore.purgeShadowRuns` can retire them; the cutover's own runs are **not** stamped, because at the cutover the
 * document *is* production history.
 */

/** The environment variable that switches the shadow on. */
export const MACHINE_SHADOW_FLAG = "MACHINE_TRANSITION_SHADOW";

const TRUTHY = new Set(["1", "true", "on", "yes"]);

/**
 * Read the flag. Anything not in {@link TRUTHY} is **off**.
 *
 * `onUnknown` is called for a non-empty value that is not recognised, so `MACHINE_TRANSITION_SHADOW=TRUE!` cannot silently
 * mean "off" in a process where an operator believes the shadow is running.
 */
export function machineShadowEnabled(
  value: string | undefined,
  onUnknown: (value: string) => void = () => undefined,
): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  if (normalized === "" || normalized === "0" || normalized === "false" || normalized === "off") {
    return false;
  }
  if (TRUTHY.has(normalized)) return true;
  onUnknown(value);
  return false;
}

export interface MachineShadowWiringDeps extends MachineVersionMapDeps {
  /** The workflow store the shadow's runs are written to (the same rows the apply path published into). */
  store: WorkflowRunStore;
}

/** Build the shadow over already-constructed ports. Split from the env read so both halves are testable. */
export function createMachineShadow(deps: MachineShadowWiringDeps): TransitionShadow {
  return createTransitionShadow({
    computer: createDocumentTransitionComputer({
      store: deps.store,
      resolver: createMachineDocumentResolver({
        sources: deps.sources,
        workflowDefinitions: deps.workflowDefinitions,
        ...(deps.guards ? { guards: deps.guards } : {}),
      }),
      // The stamp is what keeps the shadow's runs out of the due-run sweep and lets `purgeShadowRuns` retire them.
      stamp: { [SHADOW_RUN_MARKER]: "machine-shadow" },
    }),
    recorder: createShadowRecorder(),
  });
}

/**
 * The composition branch: the flag, then the wiring. `undefined` means "no shadow", which is the only shape
 * `createMachineDomain({ shadow })` treats as off.
 */
export function machineShadowFromEnv(
  env: { [MACHINE_SHADOW_FLAG]?: string | undefined },
  deps: MachineShadowWiringDeps,
  log: { warn: (line: string) => void } = { warn: (line) => console.warn(line) },
): TransitionShadow | undefined {
  const enabled = machineShadowEnabled(env[MACHINE_SHADOW_FLAG], (value) => {
    log.warn(
      `[machines] ${MACHINE_SHADOW_FLAG}="${value}" is not a recognised on/off value; the transition shadow stays OFF (accepted: 1, true, on, yes)`,
    );
  });
  if (!enabled) return undefined;
  log.warn(
    `[machines] transition shadow ON (${MACHINE_SHADOW_FLAG}): every transition is also computed through its published workflow document; mismatches are counted in noname_machine_shadow_observations_total, nothing is acted on, and the shadow's runs are stamped "${SHADOW_RUN_MARKER}"`,
  );
  return createMachineShadow(deps);
}
