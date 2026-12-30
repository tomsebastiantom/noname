import type { AdminComponentProps } from "@noname/catalog";
import { fillLabelTemplate } from "../../../lib/label-template";

type SessionsLabels = AdminComponentProps<"SessionsAdmin">;

/** Format a session duration with the flat spec templates (seconds / minutes / hours). */
export function formatSessionDuration(ms: number, labels: SessionsLabels): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) {
    return fillLabelTemplate(labels.durationSecondsTemplate, { seconds: totalSeconds });
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return fillLabelTemplate(labels.durationHoursMinutesTemplate, { hours, minutes });
  }
  return fillLabelTemplate(labels.durationMinutesSecondsTemplate, { minutes, seconds });
}
