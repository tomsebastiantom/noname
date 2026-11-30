import type {
  MachineInstanceDTO as ConsumerInstance,
  MachineInstanceSearch as ConsumerSearch,
} from "@noname/verticals/commerce/machine-contract";
import type { MachineInstanceDTO, MachineInstanceSearch } from "./ports";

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
