import type { AdminComponentProps } from "@noname/catalog";
import type { ComponentCtx } from "../../../core/components/types";
import { AdminPage } from "../shared/AdminPage";

type AccountPageProps = AdminComponentProps<"AccountPage">;

/**
 * Personal account page container (platform console today; the tenant account page also follows
 * the same card pattern).
 *
 * The page title/description are owned by the spec so the shell renders the single page heading
 * (CLI-10). This component deliberately renders no heading of its own: it only lays out the
 * account cards so adding a card does not create a second `title` that would claim the page chrome.
 */
export function AccountPage({ children }: ComponentCtx<AccountPageProps>) {
  return <AdminPage measure="reading">{children}</AdminPage>;
}
