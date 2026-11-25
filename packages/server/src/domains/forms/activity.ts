import type { ActivityTypeRegistry, RegisteredActivityType } from "../audiences/activity-rules";

/**
 * `forms.submitted` as a first-class audience activity.
 *
 * Registering it is what makes "submitted the lead-magnet form" a segment rule instead of a copied list. The facts
 * carry ids and the form revision only — no answers and no addresses — because activity rows and receipts are read
 * by rule evaluation, not by an operator looking at a lead.
 */
export const FORM_SUBMITTED_ACTIVITY_TYPE = "forms.submitted";
export const FORM_SUBMITTED_ACTIVITY_VERSION = 1 as const;

export const FORM_SUBMITTED_ACTIVITY_V1: RegisteredActivityType = {
  type: FORM_SUBMITTED_ACTIVITY_TYPE,
  version: FORM_SUBMITTED_ACTIVITY_VERSION,
  description: "A visitor submitted a published form.",
  fields: {
    form_id: { type: "string", operators: ["equals", "notEquals", "in", "exists"] },
    form_version: { type: "number", operators: ["equals", "notEquals", "gt", "gte", "lt", "lte"] },
    consent_granted: { type: "boolean", operators: ["equals"] },
  },
  validateFacts(facts: unknown): facts is Record<string, unknown> {
    if (typeof facts !== "object" || facts === null || Array.isArray(facts)) return false;
    const record = facts as Record<string, unknown>;
    return typeof record.form_id === "string" && typeof record.form_version === "number";
  },
};

export function registerFormActivityTypes(
  activityTypes: Pick<ActivityTypeRegistry, "register">,
): void {
  activityTypes.register(FORM_SUBMITTED_ACTIVITY_V1);
}
