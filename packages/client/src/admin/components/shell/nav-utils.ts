import type { AdminNavItem } from "./AdminNav";

export type NavSourceItem = {
  id: string;
  href?: string;
  defaultExpanded?: boolean;
  children?: readonly NavSourceItem[];
};

export function resolveNavItems(
  items: readonly NavSourceItem[],
  labelMap: Record<string, string>,
): AdminNavItem[] {
  return items.map((item) => ({
    id: item.id,
    ...(item.href !== undefined ? { href: item.href } : {}),
    label: labelMap[item.id] ?? item.id,
    ...(item.defaultExpanded !== undefined ? { defaultExpanded: item.defaultExpanded } : {}),
    ...(item.children ? { children: resolveNavItems(item.children, labelMap) } : {}),
  }));
}
