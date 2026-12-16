import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings for the platform schedule collections.
 *
 * Schedules are a platform collection (no tenant column); authorization is still the route's
 * platform-operator + permission guard on every request. The cursor binds the collection kind,
 * the fixed total order and, for runs, the schedule id whose history is being walked.
 */
export type ScheduleListCursorPosition = readonly [createdAt: string, id: string];
export type ScheduleRunCursorPosition = readonly [startedAt: string, id: string];

export const SCHEDULE_LIST_CURSOR_KIND = "schedules.list";
export const SCHEDULE_RUNS_CURSOR_KIND = "schedules.runs";

const SCHEDULE_LIST_SORT = "createdAt:desc,id:desc";
const SCHEDULE_RUNS_SORT = "startedAt:desc,id:desc";

export function scheduleListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: SCHEDULE_LIST_SORT });
}

export function scheduleRunsFingerprint(scheduleId: string): string {
  return pageCursorFingerprint({ filters: { scheduleId }, sort: SCHEDULE_RUNS_SORT });
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value));
}

export function assertScheduleListCursorPosition(
  raw: readonly unknown[],
): ScheduleListCursorPosition {
  if (
    raw.length !== 2 ||
    !isTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertScheduleRunCursorPosition(
  raw: readonly unknown[],
): ScheduleRunCursorPosition {
  if (
    raw.length !== 2 ||
    !isTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

let processScheduleCursorCodec: CursorCodec | null = null;

export function schedulesCursorCodec(): CursorCodec {
  if (!processScheduleCursorCodec) processScheduleCursorCodec = cursorCodecFromEnv();
  return processScheduleCursorCodec;
}

export const lazySchedulesCursorCodec: CursorCodec = {
  encode: (input) => schedulesCursorCodec().encode(input),
  decode: (token, binding) => schedulesCursorCodec().decode(token, binding),
};
