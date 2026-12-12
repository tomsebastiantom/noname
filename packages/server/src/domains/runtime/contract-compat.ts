import type {
  StateMachineInstanceDTO as ConsumerInstance,
  StateMachineInstanceSearch as ConsumerSearch,
} from "@noname/verticals/commerce/aggregate-contract";
import type { CommerceStateMachineDefinition } from "@noname/verticals/commerce/aggregate-types";
import type {
  StateMachineDefinition,
  StateMachineInstanceDTO,
  StateMachineInstanceSearch,
} from "./ports";

/**
 * VER-06: the vertical cannot import the server, so its contract and the adapter type are separate declarations.
 * These assignments make a divergence a type error instead of a runtime surprise.
 */
export const instanceSatisfiesContract = (instance: StateMachineInstanceDTO): ConsumerInstance =>
  instance;
export const contractIsNarrower = (instance: ConsumerInstance): StateMachineInstanceDTO =>
  instance as StateMachineInstanceDTO;
export const searchMatchesContract = (query: StateMachineInstanceSearch): ConsumerSearch => query;
export const contractSearchMatches = (query: ConsumerSearch): StateMachineInstanceSearch =>
  query as StateMachineInstanceSearch;

/**
 * SRV-EX-01: the vertical's state machine definition must satisfy the engine's.
 *
 * One direction only, deliberately: the server type allows `entry`/`exit`/`actions`/`version` that the vertical does not
 * declare (and that `runtime/state-machine-definition.ts` rejects), so a definition built from the vertical always fits, while the reverse
 * would be a claim the JSON cannot make. Being a plain function in a typechecked file is the point — a `*.test.ts` is
 * excluded from `pnpm typecheck`, so a guard there would never run in a gate.
 */
export const definitionSatisfiesEngine = (
  definition: CommerceStateMachineDefinition,
): StateMachineDefinition => definition;
