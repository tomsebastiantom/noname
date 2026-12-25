import {
  type PlatformAdminLanguageDto,
  platformAdminLanguageRouteTable,
  platformAdminLanguageSchema,
  platformAdminLanguageUpdateSchema,
  type UserPreferencesStateDto,
  type UserPreferencesUpdate,
  userPreferencesRouteTable,
  userPreferencesStateSchema,
  userPreferencesUpdateSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";

/**
 * Wire boundary for account-level preferences and the platform admin fallback.
 *
 * The self preference (`GET/PATCH /api/me/preferences`) and the platform fallback
 * (`GET/PUT /api/platform/admin/admin-language-fallback`) are distinct resources with distinct
 * DTOs. Both bodies are parsed through the contract before sending, and both answers are parsed
 * through the contract on return.
 */
function patchJson(body: unknown): RequestInit {
  return {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function putJson(body: unknown): RequestInit {
  return {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function loadUserPreferences(): Promise<UserPreferencesStateDto> {
  return apiFetchDataParsed(userPreferencesRouteTable.read.path, userPreferencesStateSchema);
}

export async function saveUserPreferences(
  update: UserPreferencesUpdate,
): Promise<UserPreferencesStateDto> {
  return apiFetchDataParsed(
    userPreferencesRouteTable.update.path,
    userPreferencesStateSchema,
    patchJson(userPreferencesUpdateSchema.parse(update)),
  );
}

export async function loadPlatformAdminLanguage(): Promise<PlatformAdminLanguageDto> {
  return apiFetchDataParsed(platformAdminLanguageRouteTable.read.path, platformAdminLanguageSchema);
}

export async function savePlatformAdminLanguage(
  fallbackLocale: string | null,
): Promise<PlatformAdminLanguageDto> {
  return apiFetchDataParsed(
    platformAdminLanguageRouteTable.update.path,
    platformAdminLanguageSchema,
    putJson(platformAdminLanguageUpdateSchema.parse({ fallbackLocale })),
  );
}
