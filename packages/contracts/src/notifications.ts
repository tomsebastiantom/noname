import { z } from "zod";

/**
 * Notification preferences, as the settings panel reads and writes them (CON-01).
 *
 * The client declared this shape itself and read it through `apiFetch<{ data?: … }>`; the server answered with its own
 * `NotificationPreferencesDTO`. The **response** now has one declaration and both sides parse it. The **request** body still lives
 * in the domain (`preferences.ts`), so a PUT and a GET are not yet checked against the same description — recorded, not implied.
 *
 * `triggers` and `timezone` are optional because a person who has never set them has no entry — not because they are unvalidated.
 */
export const notificationChannelPrefsDtoSchema = z.object({
  email: z.boolean(),
  sms: z.boolean(),
  push: z.boolean(),
  in_app: z.boolean(),
});

export const notificationCategoryPrefsDtoSchema = z.object({
  marketing: z.boolean(),
  operational: z.boolean(),
});

export const notificationTriggerPrefDtoSchema = z.object({ enabled: z.boolean() });

export const notificationPreferencesDtoSchema = z.object({
  channels: notificationChannelPrefsDtoSchema,
  categories: notificationCategoryPrefsDtoSchema,
  triggers: z.record(z.string(), notificationTriggerPrefDtoSchema).optional(),
  /** IANA zone; drives quiet hours. Null until the person sets one. */
  timezone: z.string().nullable().optional(),
});

export type NotificationChannelPrefsDto = z.infer<typeof notificationChannelPrefsDtoSchema>;
export type NotificationCategoryPrefsDto = z.infer<typeof notificationCategoryPrefsDtoSchema>;
export type NotificationTriggerPrefDto = z.infer<typeof notificationTriggerPrefDtoSchema>;
export type NotificationPreferencesDto = z.infer<typeof notificationPreferencesDtoSchema>;

/** The preferences route pair, as descriptors. */
export const notificationRouteTable = {
  getPreferences: {
    method: "GET",
    path: "/api/notifications/preferences",
    response: notificationPreferencesDtoSchema,
  },
  updatePreferences: {
    method: "PUT",
    path: "/api/notifications/preferences",
    response: notificationPreferencesDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

export const notificationRoutes = {
  preferences: notificationRouteTable.getPreferences.path,
} as const;
