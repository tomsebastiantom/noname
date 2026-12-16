import type { StateMachineInstanceDTO, StateMachineInstanceSearchFilter } from "./ports";

const CONTEXT_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parse a context date with the same recognised shape as the Postgres adapter's `CASE`
 * expression, preserving microseconds so both adapters encode the same position.
 */
export function parseContextDateMicros(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const match = CONTEXT_DATE_RE.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (yearText === undefined || zone === undefined) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return null;
  }
  let offsetMinutes = 0;
  if (zone !== "Z") {
    const sign = zone[0] === "+" ? 1 : -1;
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMins = Number(zone.slice(4, 6));
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }
  let milliseconds = date.getTime() - offsetMinutes * 60_000;
  let micros = BigInt((fraction ?? "").slice(0, 6).padEnd(6, "0") || "0");
  // PostgreSQL rounds a fractional second beyond microseconds rather than truncating it.
  if (fraction && fraction.length > 6 && fraction[6] !== undefined && fraction[6] >= "5") {
    micros += 1n;
    if (micros >= 1_000_000n) {
      milliseconds += 1000;
      micros -= 1_000_000n;
    }
  }
  return BigInt(milliseconds) * 1000n + micros;
}

/** The exact sort value the Postgres expression would produce for one instance. */
export function instanceSearchSortMicros(
  instance: StateMachineInstanceDTO,
  contextDateField: string | undefined,
): bigint {
  if (contextDateField) {
    const parsed = parseContextDateMicros(instance.context[contextDateField]);
    if (parsed !== null) return parsed;
  }
  return BigInt(instance.createdAt.getTime()) * 1000n;
}

function matchesContextEquals(
  context: Record<string, unknown>,
  equals: Record<string, string | number | boolean>,
): boolean {
  return Object.entries(equals).every(
    ([key, value]) => Object.hasOwn(context, key) && String(context[key]) === String(value),
  );
}

/**
 * In-memory mirror of the Postgres adapter's instance-search predicates. Kept beside the memory
 * store so the two adapters share one interpretation of the generic context filters.
 */
export function matchesInstanceSearch(
  instance: StateMachineInstanceDTO,
  query: StateMachineInstanceSearchFilter,
): boolean {
  if (query.stateMachine && instance.stateMachine !== query.stateMachine) return false;
  if (query.states?.length && !query.states.includes(instance.currentState)) return false;
  if (query.createdAfter && instance.createdAt < query.createdAfter) return false;
  if (query.createdBefore && instance.createdAt > query.createdBefore) return false;
  const sortAt = instanceSearchSortMicros(instance, query.contextDateField);
  if (query.contextDateAfter && sortAt < BigInt(query.contextDateAfter.getTime()) * 1000n) {
    return false;
  }
  if (query.contextDateBefore && sortAt > BigInt(query.contextDateBefore.getTime()) * 1000n) {
    return false;
  }
  if (query.contextExists?.some((key) => !Object.hasOwn(instance.context, key))) return false;
  if (query.contextEquals && !matchesContextEquals(instance.context, query.contextEquals)) {
    return false;
  }
  if (
    query.contextAnyOf &&
    !Object.entries(query.contextAnyOf).every(([key, values]) =>
      Object.hasOwn(instance.context, key)
        ? values.some((value) => String(instance.context[key]) === String(value))
        : false,
    )
  ) {
    return false;
  }
  const search = query.search?.trim();
  if (search) {
    const searchText = search.toLowerCase();
    const values = [
      instance.id,
      ...(query.searchContextFields ?? []).slice(0, 8).map((key) => instance.context[key]),
    ];
    if (
      !values.some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(searchText),
      )
    ) {
      return false;
    }
  }
  return true;
}

/** `sortDate DESC, id DESC`, with id compared by code unit like PostgreSQL's uuid order. */
export function compareInstanceSearchRows(
  left: StateMachineInstanceDTO,
  right: StateMachineInstanceDTO,
  contextDateField: string | undefined,
): number {
  const leftSort = instanceSearchSortMicros(left, contextDateField);
  const rightSort = instanceSearchSortMicros(right, contextDateField);
  if (leftSort !== rightSort) return leftSort < rightSort ? 1 : -1;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}
