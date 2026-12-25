import {
  type AdminLanguageStateDto,
  adminLanguagePreferenceUpdateSchema,
  adminLanguageRouteTable,
  adminLanguageStateSchema,
  type PlatformAdminLanguageDto,
  platformAdminLanguageRouteTable,
  platformAdminLanguageSchema,
  platformAdminLanguageUpdateSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";

/**
 * Wire boundary for admin-UI language (M3).
 *
 * The self preference (`/api/admin/language`) and the platform fallback
 * (`/api/platform/admin/language`) are distinct routes with distinct DTOs. Both bodies are parsed
 * through the contract before sending, and both answers are parsed through the contract on return.
 */
function putJson(body: unknown): RequestInit {
  return {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function loadAdminLanguage(): Promise<AdminLanguageStateDto> {
  return apiFetchDataParsed(adminLanguageRouteTable.read.path, adminLanguageStateSchema);
}

export async function saveAdminLanguage(locale: string | null): Promise<AdminLanguageStateDto> {
  return apiFetchDataParsed(
    adminLanguageRouteTable.update.path,
    adminLanguageStateSchema,
    putJson(adminLanguagePreferenceUpdateSchema.parse({ locale })),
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
