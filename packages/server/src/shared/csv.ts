/**
 * CSV output shared by every export path (RFC-REPORTS-001 §6).
 *
 * Two rules are not negotiable, and both are here so they cannot drift between consumers:
 *
 * - **RFC 4180 quoting**: every cell is quoted and quotes are doubled, so a comma, quote or newline
 *   in data can never shift a column.
 * - **Formula injection**: a value beginning with `= + - @` (or a tab/CR/LF) is prefixed with a tab
 *   *inside* the quotes. OWASP is explicit that the common `'` prefix is unreliable in Excel — Excel
 *   strips it on re-save — while the tab survives. The tab becomes part of the value for a
 *   programmatic reader; that is the correct trade for a file whose destination is a spreadsheet.
 */

const FORMULA_PREFIX = /^[=+\-@\t\r\n]/;

/** A UTF-8 BOM, or Excel mis-decodes accented content on Windows. */
export const CSV_BOM = "\uFEFF";

export const CSV_EOL = "\r\n";

export function csvCell(value: string): string {
  const guarded = FORMULA_PREFIX.test(value) ? `\t${value}` : value;
  return `"${guarded.replace(/"/g, '""')}"`;
}

/** One CSV value from arbitrary stored data (null, arrays, consent objects, scalars). */
export function csvValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => String(item)).join("; ");
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.granted === "boolean") return record.granted ? "granted" : "not granted";
    return JSON.stringify(record);
  }
  return String(value);
}

/** A whole file: BOM, CRLF rows, quoted cells. No comment line — it breaks most parsers. */
export function csvDocument(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  return `${CSV_BOM}${rows.map((row) => row.map(csvCell).join(",")).join(CSV_EOL)}`;
}
