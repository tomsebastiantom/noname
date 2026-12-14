import { adminComponentSchemas, catalogComponentSchemas } from "@noname/catalog";
import { isPageBlock } from "@noname/catalog/capabilities";
import { editorComponentOverrideLabels } from "@noname/layout-defaults";

/**
 * Not draggable in the storefront visual editor.
 *
 * The admin panels are derived from the catalogue rather than listed: an admin component that exists cannot be dragged
 * into a storefront, and adding one to the catalogue does not require remembering this file (CAT-04). The storefront
 * components are derived too (CAT-07): one that declares `capabilities.pageBlock: false` — session-bound or app-level
 * rather than a page block — cannot be dragged into a page, so renaming it cannot silently make it draggable.
 */
export const PALETTE_EXCLUDED_TYPES = new Set<string>([
  ...Object.keys(adminComponentSchemas),
  ...Object.keys(catalogComponentSchemas).filter((type) => !isPageBlock(type)),
]);

export type EditorComponentOverride = {
  label?: string;
  preferredParentType?: string;
  /** Layout config keys → CMS state keys for `$state` bindings on new blocks. */
  configStateBindings?: Record<string, string>;
  seedLabels?: Record<string, unknown>;
  seedConfig?: Record<string, unknown>;
  /** Extra field paths to hide from props panel (e.g. complex wiring). */
  hiddenFields?: string[];
};

/** Editor-only hints — schemas remain the source of truth for fields and types. */
export const EDITOR_COMPONENT_OVERRIDES: Record<string, EditorComponentOverride> = {
  TextBase: {
    ...editorComponentOverrideLabels.TextBase,
    preferredParentType: "StackBase",
  },
  ButtonBase: {
    ...editorComponentOverrideLabels.ButtonBase,
    preferredParentType: "StackBase",
  },
  ImageBase: {
    preferredParentType: "StackBase",
    seedConfig: { src: "https://placehold.co/800x400" },
  },
  GridBase: {
    preferredParentType: "StackBase",
  },
  Hero: {
    ...editorComponentOverrideLabels.Hero,
    preferredParentType: "StackBase",
  },
  ProductGrid: {
    ...editorComponentOverrideLabels.ProductGrid,
    preferredParentType: "StackBase",
    // `minColumnWidthPx`/`gap` come from the schema's defaults; only labels are seeded here.
    seedLabels: {
      ...editorComponentOverrideLabels.ProductGrid.seedLabels,
      description: null,
    },
  },
  ProductCard: {
    ...editorComponentOverrideLabels.ProductCard,
    preferredParentType: "ProductGrid",
    configStateBindings: {
      productId: "productId",
      title: "title",
      price: "price",
      image: "image",
      description: "description",
    },
  },
  ProductInfo: {
    ...editorComponentOverrideLabels.ProductInfo,
    preferredParentType: "StackBase",
    configStateBindings: {
      productId: "productId",
      title: "title",
      price: "price",
      image: "image",
      description: "description",
    },
    seedConfig: { currency: "CAD", imageAlt: null, maxQuantity: 99 },
  },
  CartDrawer: {
    ...editorComponentOverrideLabels.CartDrawer,
    preferredParentType: "StackBase",
  },
  CheckoutButton: {
    ...editorComponentOverrideLabels.CheckoutButton,
    preferredParentType: "StackBase",
  },
  CollectionPage: {
    ...editorComponentOverrideLabels.CollectionPage,
    preferredParentType: "StackBase",
    seedConfig: {
      listingKey: "featured-products",
      contentType: "product",
      collectionSlug: null,
      pageSize: 12,
      currency: "CAD",
      productIdField: "productId",
      titleField: "title",
      priceField: "price",
      imageField: "image",
      descriptionField: "description",
    },
  },
  SearchResults: {
    ...editorComponentOverrideLabels.SearchResults,
    preferredParentType: "StackBase",
    seedConfig: {
      listingKey: "product-search",
      contentType: "product",
      collectionSlug: null,
      pageSize: 12,
      currency: "CAD",
      productIdField: "productId",
      titleField: "title",
      priceField: "price",
      imageField: "image",
      descriptionField: "description",
    },
  },
  Pagination: {
    ...editorComponentOverrideLabels.Pagination,
    preferredParentType: "StackBase",
    seedConfig: { listingKey: "featured-products" },
  },
};
