import { specProps } from "@noname/documents";

/**
 * The platform demo storefront layout.
 *
 * It lived in `@noname/layout-defaults`, which is the catalogue of required layouts — a demo page is not a
 * required layout, and keeping it there exported demo copy ("Welcome to Noname", "Platform demo") from a
 * shared package. It is seeding data and now lives with the seeder that writes it.
 */
export const demoSpec = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: specProps({ direction: "column", gap: 24, align: "stretch" }, {}),
      children: ["header", "promo", "intro", "actions"],
    },
    promo: {
      type: "TextBase",
      visible: { $state: "/flags/show_summer_sale" },
      props: specProps(
        { variant: "h3", align: "center" },
        { content: "Summer sale — 20% off yoga mats this week!" },
      ),
    },
    header: {
      type: "TextBase",
      props: specProps({ variant: "h1", align: "center" }, { content: "Welcome to Noname" }),
    },
    intro: {
      type: "TextBase",
      props: specProps(
        { variant: "body", align: "center" },
        {
          content:
            "Platform demo — core layout components only. Enable an extension via catalog manifest for domain-specific UI.",
        },
      ),
    },
    actions: {
      type: "StackBase",
      props: specProps({ direction: "row", gap: 12, align: "center" }, {}),
      children: ["cta"],
    },
    cta: {
      type: "ButtonBase",
      props: specProps({ variant: "primary", action: null }, { label: "Get started" }),
    },
  },
};
