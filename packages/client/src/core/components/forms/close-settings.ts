/**
 * The closed page's settings, converted between the editor and the wire (RFC-FORM-003 §5.3).
 *
 * `<input type="datetime-local">` speaks the browser's **local** wall clock (`2026-12-24T18:00`), while the form
 * setting is an ISO instant so a tenant in one timezone and a server in another close the form at the same moment.
 * One module owns the conversion, because a second copy is how a form closes nine hours early for one tenant.
 */

/**
 * A `datetime-local` value as the ISO instant to store, or null when the operator cleared the control.
 *
 * A value the picker cannot have produced is null rather than an invalid instant: `new Date("next tuesday")` is an
 * Invalid Date, and storing its `toISOString()` would throw inside the save without naming the field.
 */
export function closeAtFromLocal(value: string | null | undefined): string | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/**
 * An ISO instant as the `datetime-local` value, in the browser's local time, or "" when there is none.
 *
 * The seconds are trimmed: the picker does not show them, and a value with seconds makes the control render as if it
 * had been edited.
 */
export function localFromCloseAt(iso: string | null | undefined): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** A numeric input's text as a whole number, or null when it is empty (which means "no cap"). */
export function closeAfterFromInput(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}
