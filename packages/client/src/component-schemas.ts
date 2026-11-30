import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { commerceComponentSchemas } from "@noname/catalog";
import { z } from "zod";

const baseComponentSchemas = {
  GridBase: {
    props: z.object({
      columns: z.number().min(1).max(6).default(3),
      gap: z.number().min(0).default(16),
    }),
    slots: ["default"],
    description: "CSS Grid container for layout",
  },
  StackBase: {
    props: z.object({
      direction: z.enum(["row", "column"]).default("column"),
      gap: z.number().min(0).default(16),
      align: z.enum(["start", "center", "end", "stretch"]).default("stretch"),
    }),
    slots: ["default"],
    description: "Flexbox stack container",
  },
  TextBase: {
    props: z.object({
      content: z.string(),
      variant: z.enum(["h1", "h2", "h3", "body", "caption"]).default("body"),
      align: z.enum(["left", "center", "right"]).default("left"),
    }),
    slots: [],
    description: "Text block with variant styles",
  },
  ButtonBase: {
    props: z.object({
      label: z.string(),
      variant: z.enum(["primary", "secondary", "outline"]).default("primary"),
      action: z.string().nullable(),
    }),
    slots: [],
    description: "Clickable button that dispatches an action",
  },
  ImageBase: {
    props: z.object({
      src: z.string(),
      alt: z.string().default(""),
      fit: z.enum(["cover", "contain", "fill"]).default("cover"),
      width: z.number().nullable(),
      height: z.number().nullable(),
    }),
    slots: [],
    description: "Responsive image with object-fit",
  },
};

export const componentSchemas = {
  // Our base schemas are canonical — spread after shadcn so they win name conflicts.
  ...shadcnComponentDefinitions,
  ...baseComponentSchemas,
  // Commerce components come from the catalogue; restating them here is how ctaLabel/ctaText drifted (CAT-02).
  Hero: commerceComponentSchemas.Hero,
  ProductCard: commerceComponentSchemas.ProductCard,
};
