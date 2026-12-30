import { fillLabelTemplate } from "../../../lib/label-template";

/** Format a millisecond value with the surface's spec label (never a hardcoded unit). */
export function formatMilliseconds(milliseconds: number, template: string): string {
  return fillLabelTemplate(template, { milliseconds });
}
