import { type FlagDto, flagsRoutes, flagsRouteTable } from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";

/**
 * A flag as the API returns it. The local copy typed `type`/`status` as `string`, so a renamed status on the
 * server compiled here and rendered an empty row.
 */
export type FlagRow = FlagDto;

export async function listFlags(): Promise<FlagRow[]> {
  // Path and response come from one descriptor (CON-03), so the URL and the schema cannot drift apart.
  return apiFetchDataParsed(flagsRouteTable.list.path, flagsRouteTable.list.response);
}

export async function setBooleanFlagValue(flagId: string, next: boolean): Promise<void> {
  await apiFetchVoid(flagsRoutes.byId(flagId), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      defaultValue: next,
      targeting: [{ priority: 0, condition: { type: "always" }, value: next }],
    }),
  });
}
