import { catalogActionProps } from "@noname/catalog";
import { commerceActionSchemas } from "@noname/extensions/commerce/catalog-schemas";
import { coreActionSchemas } from "../../core/catalog-schemas";

/** Auth/admin actions stay out of the merchant-facing picker. */
const EDITOR_ACTION_DENY = new Set([
  "login",
  "logout",
  "idpLogin",
  "requestPasswordReset",
  "confirmPasswordReset",
  "register",
  "verifyMfa",
  "confirmMfaEnrollment",
]);

export type StorefrontActionOption = {
  id: string;
  label: string;
};

let cachedOptions: StorefrontActionOption[] | null = null;

export function storefrontEditorActionOptions(): StorefrontActionOption[] {
  if (cachedOptions) return cachedOptions;

  const merged = { ...coreActionSchemas, ...commerceActionSchemas };
  cachedOptions = Object.entries(merged)
    .filter(([id]) => !EDITOR_ACTION_DENY.has(id))
    .map(([id, schema]) => ({
      id,
      label: schema.description?.trim() || id,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return cachedOptions;
}

/**
 * Whether a prop names an action.
 *
 * The suffix was the type: any prop ending in `Action` was an action field, and any component naming its prop
 * something else was invisible (CAT-05). When the component is known, its declaration decides; the suffix remains only
 * as the fallback for a component that has not declared one.
 */
export function isActionFieldKey(key: string, componentType?: string): boolean {
  if (key === "action") return true;
  if (componentType) {
    const declared = catalogActionProps(componentType);
    if (declared.length > 0) return declared.includes(key);
  }
  return key.endsWith("Action");
}
