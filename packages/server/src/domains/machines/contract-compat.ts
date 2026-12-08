import type {
  MachineInstanceDTO as ConsumerInstance,
  MachineInstanceSearch as ConsumerSearch,
} from "@noname/verticals/commerce/machine-contract";
import type { CommerceMachineDefinition } from "@noname/verticals/commerce/machines";
import type { MachineDefinition, MachineInstanceDTO, MachineInstanceSearch } from "./ports";

/**
 * VER-06: the vertical cannot import the server, so its contract and the adapter type are separate declarations.
 * These assignments make a divergence a type error instead of a runtime surprise.
 */
export const instanceSatisfiesContract = (instance: MachineInstanceDTO): ConsumerInstance =>
  instance;
export const contractIsNarrower = (instance: ConsumerInstance): MachineInstanceDTO =>
  instance as MachineInstanceDTO;
export const searchMatchesContract = (query: MachineInstanceSearch): ConsumerSearch => query;
export const contractSearchMatches = (query: ConsumerSearch): MachineInstanceSearch =>
  query as MachineInstanceSearch;

/**
 * SRV-EX-01: the vertical's machine definition must satisfy the engine's.
 *
 * One direction only, deliberately: the server type allows `entry`/`exit`/`actions`/`version` that the vertical does not
 * declare (and that `machines/machine-definition.ts` rejects), so a definition built from the vertical always fits, while the reverse
 * would be a claim the JSON cannot make. Being a plain function in a typechecked file is the point — a `*.test.ts` is
 * excluded from `pnpm typecheck`, so a guard there would never run in a gate.
 */
export const definitionSatisfiesEngine = (
  definition: CommerceMachineDefinition,
): MachineDefinition => definition;
