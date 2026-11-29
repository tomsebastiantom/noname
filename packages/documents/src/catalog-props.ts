/**
 * Spec-driven-UI props contract — flat props only (config + labels merged at top level).
 * See skills/spec-driven-ui/props-contract.md
 *
 * Used by: seeding profiles and layout defaults.
 */

/**
 * Plain-data variant for seed scripts and tests that build spec JSON (no zod). Flat merge of config +
 * labels.
 *
 * A key present in both is **rejected**: the merge used to let `labels` silently win, and the login
 * spec did exactly that with `providers` (an array in config, a label map in labels), producing a
 * component whose props depended on argument order. Throwing makes the mistake visible at seed/build
 * time instead of in the rendered page.
 */
export function specProps<
  TConfig extends Record<string, unknown>,
  TLabels extends Record<string, unknown>,
>(config: TConfig, labels: TLabels) {
  const duplicates = Object.keys(labels).filter((key) => key in config);
  if (duplicates.length > 0) {
    throw new Error(
      `specProps: ${duplicates.join(", ")} defined in both config and labels; ` +
        "move the value to one side (flat props, one owner)",
    );
  }
  return { ...config, ...labels };
}
