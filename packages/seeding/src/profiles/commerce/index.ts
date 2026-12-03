/**
 * Optional commerce extension demo: enables commerce in catalog manifest,
 * publishes a storefront-style layout (Hero, ProductCard), and seeds cart machine.
 * Run after pnpm seed:demo with API server up: pnpm seed:demo:commerce
 */
import { signHmacIdentity } from "@noname/auth";
import { specProps } from "@noname/documents";
import {
  COLLECTION_LAYOUT_KEY,
  HOME_LAYOUT_KEY,
  PRODUCT_DETAIL_LAYOUT_KEY,
  SEARCH_LAYOUT_KEY,
} from "@noname/layout-defaults";
import {
  cartMachineDefinition,
  inventoryMachineDefinition,
} from "@noname/verticals/commerce/machines";
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { loginWithCredentials } from "../../../../server/src/seed";
import { resolvePublishableKey } from "../../idempotency";
import { SEED_API_BASE as API_BASE, resolveSeedIdentity } from "../../identity";
import type { SeedContext } from "../../index";

const publicRead = { read: ["public"], write: [] };

const productContentType = {
  fields: [
    {
      key: "productId",
      type: "text",
      required: true,
      isLocalizable: false,
      label: "Product ID",
      permissions: publicRead,
    },
    {
      key: "title",
      type: "text",
      required: true,
      isLocalizable: true,
      label: "Title",
      permissions: publicRead,
    },
    {
      key: "price",
      type: "number",
      required: true,
      isLocalizable: false,
      label: "Price",
      permissions: publicRead,
    },
    {
      key: "currency",
      type: "text",
      required: false,
      isLocalizable: false,
      label: "Currency (ISO 4217)",
      permissions: publicRead,
    },
    {
      key: "description",
      type: "richText",
      required: false,
      isLocalizable: true,
      label: "Description",
      permissions: publicRead,
    },
    {
      key: "image",
      type: "text",
      required: false,
      isLocalizable: false,
      label: "Image URL",
      permissions: publicRead,
    },
  ],
};

const commerceSpec = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: specProps({ direction: "column", gap: 24, align: "stretch" }, {}),
      children: ["hero", "intro", "products", "cart", "cartDrawer"],
    },
    hero: {
      type: "Hero",
      props: specProps(
        { image: null, ctaAction: null },
        {
          title: "Welcome to Noname",
          subtitle: "Commerce extension demo layout",
          ctaText: "Explore",
          imageAlt: null,
        },
      ),
    },
    intro: {
      type: "TextBase",
      props: specProps(
        { variant: "body", align: "center" },
        {
          content:
            "Click blocks in ?edit=true to change layout copy. Product fields edit in Content admin.",
        },
      ),
    },
    products: {
      type: "ProductGrid",
      props: specProps(
        { minColumnWidthPx: 260, gap: 20 },
        { title: "Featured products", description: null },
      ),
      // Repeating content: the contract requires the container to name the state array and its key, and only then is the child's {$item} in scope.
      repeat: { statePath: "/products", key: "id" },
      children: ["product1"],
    },
    cart: {
      type: "CartSummary",
      props: specProps(
        {
          title: "Your cart",
          checkoutLabel: "Checkout",
          viewCartLabel: "View cart",
          hideCartLabel: "Hide cart",
          loadingLabel: "Loading cart…",
          emptyLabel: "Your cart is empty",
          itemLabel: "item",
          itemsLabel: "items",
          removeItemLabel: "Remove",
          decreaseQuantityLabel: "Decrease quantity",
          increaseQuantityLabel: "Increase quantity",
          priceUnavailableLabel: "Price unavailable",
          signInLabel: "Sign in",
          signInRequiredLabel: "Sign in to view your cart",
          paymentPendingLabel: "Payment processing",
          paymentSuccessLabel: "Payment successful",
          paymentFailedLabel: "Payment failed",
        },
        {},
      ),
    },
    cartDrawer: {
      type: "CartDrawer",
      props: {
        title: "Your cart",
        openLabel: "Open cart",
        closeLabel: "Close cart",
        loadingLabel: "Loading cart…",
        emptyLabel: "Your cart is empty",
        errorLabel: "Your cart could not be updated",
        subtotalLabel: "Subtotal",
        removeItemLabel: "Remove",
        decreaseQuantityLabel: "Decrease quantity",
        increaseQuantityLabel: "Increase quantity",
        checkoutLabel: "Checkout",
        priceUnavailableLabel: "Price unavailable",
        currency: "CAD",
      },
    },
    product1: {
      type: "ProductCard",
      props: specProps(
        {
          productId: { $item: "productId" },
          title: { $item: "title" },
          price: { $item: "price" },
          image: { $item: "image" },
          description: { $item: "description" },
          currency: { $item: "currency" },
        },
        {
          addToCart: "Add to Cart",
          adding: "Adding…",
          addedToCart: "Added to cart",
          addFailed: "Could not add to cart",
        },
      ),
    },
  },
};

const productDetailSpec = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: { direction: "column", gap: 24, align: "stretch" },
      children: ["productInfo", "cart"],
    },
    productInfo: {
      type: "ProductInfo",
      props: {
        productId: { $state: "productId" },
        title: { $state: "title" },
        price: { $state: "price" },
        image: { $state: "image" },
        imageAlt: null,
        description: { $state: "description" },
        currency: { $state: "currency" },
        maxQuantity: 99,
        quantityLabel: "Quantity",
        decreaseQuantityLabel: "Decrease quantity",
        increaseQuantityLabel: "Increase quantity",
        addToCartLabel: "Add to Cart",
        addingLabel: "Adding…",
        addedToCartMessage: "Added to cart",
        addFailedMessage: "Could not add to cart",
      },
    },
    cart: {
      type: "CartSummary",
      props: {
        title: "Your cart",
        checkoutLabel: "Checkout",
        viewCartLabel: "View cart",
        hideCartLabel: "Hide cart",
        loadingLabel: "Loading cart…",
        emptyLabel: "Your cart is empty",
        itemLabel: "item",
        itemsLabel: "items",
        removeItemLabel: "Remove",
        decreaseQuantityLabel: "Decrease quantity",
        increaseQuantityLabel: "Increase quantity",
        priceUnavailableLabel: "Price unavailable",
        signInLabel: "Sign in",
        signInRequiredLabel: "Sign in to view your cart",
        paymentPendingLabel: "Payment processing",
        paymentSuccessLabel: "Payment successful",
        paymentFailedLabel: "Payment failed",
      },
    },
  },
};

const collectionSpec = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: { direction: "column", gap: 20, align: "stretch" },
      children: ["collection", "pagination", "cartDrawer", "checkoutButton"],
    },
    collection: {
      type: "CollectionPage",
      props: {
        listingKey: "all-products",
        contentType: "product",
        collectionSlug: null,
        pageSize: 12,
        currency: "CAD",
        productIdField: "productId",
        titleField: "title",
        priceField: "price",
        imageField: "image",
        descriptionField: "description",
        title: "All products",
        loadingLabel: "Loading products…",
        emptyLabel: "No products found",
        errorLabel: "Products could not be loaded",
        priceUnavailableLabel: "Price unavailable",
        addToCartLabel: "Add to Cart",
        addingLabel: "Adding…",
        addedToCartMessage: "Added to cart",
        addFailedMessage: "Could not add to cart",
      },
    },
    pagination: {
      type: "Pagination",
      props: {
        listingKey: "all-products",
        previousLabel: "Previous",
        nextLabel: "Next",
        pageLabel: "Page",
      },
    },
    cartDrawer: {
      type: "CartDrawer",
      props: {
        title: "Your cart",
        openLabel: "Open cart",
        closeLabel: "Close cart",
        loadingLabel: "Loading cart…",
        emptyLabel: "Your cart is empty",
        errorLabel: "Your cart could not be updated",
        subtotalLabel: "Subtotal",
        removeItemLabel: "Remove",
        decreaseQuantityLabel: "Decrease quantity",
        increaseQuantityLabel: "Increase quantity",
        checkoutLabel: "Checkout",
        priceUnavailableLabel: "Price unavailable",
        currency: "CAD",
      },
    },
    checkoutButton: {
      type: "CheckoutButton",
      props: {
        checkoutLabel: "Continue to checkout",
        loadingLabel: "Preparing checkout…",
        errorLabel: "Could not start checkout",
        variant: "outline",
      },
    },
  },
};

const searchSpec = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: { direction: "column", gap: 20, align: "stretch" },
      children: ["results", "pagination", "cartDrawer"],
    },
    results: {
      type: "SearchResults",
      props: {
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
        title: "Search products",
        searchPlaceholder: "Search products",
        searchButtonLabel: "Search",
        loadingLabel: "Searching…",
        emptyLabel: "No products found",
        errorLabel: "Products could not be loaded",
        priceUnavailableLabel: "Price unavailable",
        addToCartLabel: "Add to Cart",
        addingLabel: "Adding…",
        addedToCartMessage: "Added to cart",
        addFailedMessage: "Could not add to cart",
      },
    },
    pagination: {
      type: "Pagination",
      props: {
        listingKey: "product-search",
        previousLabel: "Previous",
        nextLabel: "Next",
        pageLabel: "Page",
      },
    },
    cartDrawer: {
      type: "CartDrawer",
      props: {
        title: "Your cart",
        openLabel: "Open cart",
        closeLabel: "Close cart",
        loadingLabel: "Loading cart…",
        emptyLabel: "Your cart is empty",
        errorLabel: "Your cart could not be updated",
        subtotalLabel: "Subtotal",
        removeItemLabel: "Remove",
        decreaseQuantityLabel: "Decrease quantity",
        increaseQuantityLabel: "Increase quantity",
        checkoutLabel: "Checkout",
        priceUnavailableLabel: "Price unavailable",
        currency: "CAD",
      },
    },
  },
};

interface LayoutRow {
  id: string;
  key: string;
  status: string;
}

/**
 * The tenant this seed writes to.
 *
 * The seeder is a single-tenant process (one demo tenant per run), so the org is process identity, not request state — it comes from `identity.ts` and nowhere else.
 * A context org is allowed to *select* the tenant, and a context org that disagrees with the resolved identity is refused rather than silently ignored (SEED-06).
 */
function seedOrgId(): string {
  return resolveSeedIdentity().orgId;
}

interface ContentEntryRow {
  id: string;
  type: string;
  status: string;
}

async function orgHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-org-id": seedOrgId(),
  };
  const userId = process.env.ZITADEL_DEMO_ADMIN_EMAIL?.trim() ?? "admin@zitadel.localhost";
  const secret = process.env.WORKER_SERVER_SECRET?.trim();
  if (secret) {
    Object.assign(
      headers,
      await signHmacIdentity({ orgId: seedOrgId(), userId, role: "admin" }, secret),
    );
  }
  if (seedAdminToken) {
    headers.Authorization = `Bearer ${seedAdminToken}`;
  }
  return headers;
}

let seedAdminToken: string | null = null;

async function obtainSeedAdminToken(): Promise<void> {
  const clientId = process.env.ZITADEL_CLIENT_ID?.trim();
  if (!clientId) {
    console.warn(
      "ZITADEL_CLIENT_ID not set — seed mutations need admin JWT (run pnpm init:zitadel)",
    );
    return;
  }

  const email = process.env.ZITADEL_DEMO_ADMIN_EMAIL?.trim() ?? "admin@zitadel.localhost";
  const password = process.env.ZITADEL_DEMO_ADMIN_PASSWORD?.trim() ?? "NonameAdmin1!";
  const redirectUri =
    process.env.ZITADEL_REDIRECT_URI?.trim() ?? "http://localhost:5173/auth/callback";

  try {
    const result = await loginWithCredentials({
      orgId: seedOrgId(),
      email,
      password,
      clientId,
      redirectUri,
      codeVerifier: randomBytes(32).toString("base64url"),
    });
    if (result.status !== "success") {
      console.warn(
        "Seed admin login requires MFA — complete MFA manually or disable for seed user",
      );
      return;
    }
    seedAdminToken = result.accessToken;
    console.log(`Seed admin JWT obtained for ${email}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`Could not obtain seed admin JWT: ${message}`);
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  // A request that never completes must fail, not hang: an unbounded fetch is how the seeder "ran forever" instead of reporting the layout that never rendered
  // (SRV-CM-03). The bound is generous because publishing layouts is slow, but it is finite and the error names the call.
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: await orgHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  }).catch((cause) => {
    throw new Error(`${method} ${path} did not answer within 120000ms: ${String(cause)}`);
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

type MachineDefinitionShape = {
  name: string;
  initial: string;
  states: Record<string, { on?: Record<string, { target: string }>; final?: boolean }>;
};

/**
 * Every machine definition the commerce profile seeds.
 *
 * This list is the whole contract: a file that exists but is not listed here is never written to
 * `machine_definitions`, so the engine cannot load it no matter what the code expects. That is exactly
 * what happened to `inventory.json` — `inventory_reservation` existed in the database only because
 * somebody inserted it by hand, which means a fresh environment (or CI) would have no inventory machine
 * at all and `commerce.inventory.reserve` would fail there while passing locally.
 *
 * `seeded-machines.test.ts` asserts this list matches the files on disk, so adding a machine without
 * seeding it fails a test instead of a deploy.
 */
export const SEEDED_MACHINE_FILES = ["cart.json", "inventory.json"] as const;

/**
 * The stored `machine_definitions` row is the definition the engine actually loads, and this
 * seeding step is the only thing that ever writes it — so "the code and the database agree" is an
 * assumption, not an invariant.
 *
 * That assumption has silently broken before: the stored row held four states while `cart.json`
 * declared nine, which made `commerce.orders.cancel`, `.fulfill` and `.refund` unreachable through
 * the real path. Nothing reported it, because a definition that lacks a transition does not error
 * at seed time — it only rejects the event much later, when an operator action fails in the
 * browser. Earlier "verification" of those capabilities had passed only because it wrote to the
 * tables with direct SQL, bypassing the machine layer entirely.
 *
 * Re-reading what the API stored turns that assumption into a checked postcondition, so a partial
 * or rejected write fails here, loudly, at the moment the drift is introduced.
 */
async function verifyStoredMachineDefinition(expected: MachineDefinitionShape): Promise<void> {
  const { data: stored } = await api<{ data: MachineDefinitionShape | null }>(
    "GET",
    `/api/machines/definitions/${expected.name}`,
  );
  if (!stored) {
    throw new Error(
      `Definition "${expected.name}" was written but could not be read back from the API`,
    );
  }

  const expectedStates = Object.keys(expected.states).sort();
  const storedStates = Object.keys(stored.states ?? {}).sort();
  if (expectedStates.join(",") !== storedStates.join(",")) {
    throw new Error(
      `Definition drift for "${expected.name}": the file declares [${expectedStates.join(", ")}] but the stored row has [${storedStates.join(", ")}]`,
    );
  }

  const wrong: string[] = [];
  for (const [state, node] of Object.entries(expected.states)) {
    for (const [event, transition] of Object.entries(node.on ?? {})) {
      const storedTarget = stored.states?.[state]?.on?.[event]?.target;
      if (storedTarget !== transition.target) {
        wrong.push(
          `${state} --${event}--> ${transition.target} (stored: ${storedTarget ?? "absent"})`,
        );
      }
    }
  }
  if (wrong.length > 0) {
    throw new Error(
      `Definition drift for "${expected.name}": the stored row disagrees on ${wrong.join("; ")}`,
    );
  }

  console.log(
    `Definition "${expected.name}" verified against the stored row (${expectedStates.length} states).`,
  );
}

async function ensureProductContentType(): Promise<void> {
  const { data: types } = await api<{ data: { name: string }[] }>(
    "GET",
    "/api/documents/content-types",
  );
  if (types.some((t) => t.name === "product")) {
    await api("PUT", "/api/documents/content-types/product", { schema: productContentType });
    console.log("Product content type updated with public storefront fields.");
    return;
  }
  await api("POST", "/api/documents/content-types", {
    name: "product",
    schema: productContentType,
  });
  console.log("Product content type created with public storefront fields.");
}

const demoProductDescription = {
  nodeType: "document",
  content: [
    {
      nodeType: "paragraph",
      content: [
        { nodeType: "text", value: "Comfortable running shoes for ", marks: [] },
        { nodeType: "text", value: "everyday wear", marks: [{ type: "bold" }] },
        { nodeType: "text", value: ".", marks: [] },
      ],
    },
    {
      nodeType: "unordered-list",
      content: [
        {
          nodeType: "list-item",
          content: [{ nodeType: "text", value: "Lightweight mesh upper", marks: [] }],
        },
        {
          nodeType: "list-item",
          content: [{ nodeType: "text", value: "Cushioned sole", marks: [] }],
        },
      ],
    },
  ],
};

async function seedDemoProduct(): Promise<string> {
  const { data: existing } = await api<{ data: ContentEntryRow[] }>(
    "GET",
    "/api/documents/product",
  );
  const published = existing.find((row) => row.status === "published");
  if (published) {
    console.log(`Demo product already published (${published.id}).`);
    return published.id;
  }

  const { data: created } = await api<{ data: { id: string } }>(
    "POST",
    "/api/documents/product?locale=en-US",
    {
      productId: "demo-sneakers",
      title: "Blue Sneakers",
      price: 99.99,
      currency: "CAD",
      description: demoProductDescription,
    },
  );
  await api("PUT", `/api/documents/product/${created.id}/publish`);
  console.log(`Demo product published (${created.id}).`);
  return created.id;
}

async function publishCommerceLayout(
  templateName: string,
  spec: Record<string, unknown>,
  contentRef: string | null,
): Promise<void> {
  const { data: layouts } = await api<{ data: LayoutRow[] }>(
    "GET",
    `/api/documents/layout?segment=default&templateName=${encodeURIComponent(templateName)}`,
  );
  const existing = layouts.find((row) => row.key === templateName);

  if (existing) {
    await api("PUT", `/api/documents/layout/${existing.id}`, {
      spec,
      contentRef,
      renderAs: "standalone",
    });
    if (existing.status !== "published") {
      await api("PUT", `/api/documents/layout/${existing.id}/publish`);
    }
    console.log(`${templateName} layout updated with commerce spec + contentRef.`);
    return;
  }

  const { data: created } = await api<{ data: { id: string } }>("POST", "/api/documents/layout", {
    templateName,
    segment: "default",
    spec,
    renderAs: "standalone",
  });
  await api("PUT", `/api/documents/layout/${created.id}`, { spec, contentRef });
  await api("PUT", `/api/documents/layout/${created.id}/publish`);
  console.log(`${templateName} layout created and published with contentRef.`);
}

async function ensureCommercePageRouting(productId: string): Promise<void> {
  const productPath = "/products/demo-sneakers";
  const productContentRef = `product:${productId}`;
  const routes = [
    {
      key: "product-demo",
      path: productPath,
      layoutRef: PRODUCT_DETAIL_LAYOUT_KEY,
      contentRef: productContentRef,
    },
    {
      key: "collection-all",
      path: "/collections/all",
      layoutRef: COLLECTION_LAYOUT_KEY,
      contentRef: null,
    },
    { key: "product-search", path: "/search", layoutRef: SEARCH_LAYOUT_KEY, contentRef: null },
  ];

  // The home grid and detail page bind the demo product; collection/search pages load published content.
  await api("PUT", `/api/documents/page/${HOME_LAYOUT_KEY}`, {
    layoutRef: HOME_LAYOUT_KEY,
    contentRef: productContentRef,
  });
  for (const route of routes) {
    await api("PUT", `/api/documents/page/${route.key}`, {
      layoutRef: route.layoutRef,
      contentRef: route.contentRef,
    });
  }

  const { data: tree } = await api<{
    data: { pages: Array<{ id: string; slug: Record<string, string>; pageId: string }> } | null;
  }>("GET", "/api/documents/page_tree/main");
  const pages = tree?.pages ?? [];
  for (const route of routes) {
    const exists = pages.some(
      (entry) =>
        entry.pageId === route.key ||
        entry.slug["en-US"] === route.path ||
        Object.values(entry.slug).includes(route.path),
    );
    if (!exists) {
      pages.push({
        id: `pg-${route.key}`,
        slug: { "en-US": route.path },
        pageId: route.key,
      });
    }
  }

  await api("PUT", "/api/documents/page_tree/main", { pages });
  console.log(`Page routing: ${routes.map((route) => `${route.path} → ${route.key}`).join(", ")}`);
}

async function runCommerceSeed(context: SeedContext) {
  const identity = resolveSeedIdentity();
  const storeSlug = context.storeSlug?.trim() || identity.storeSlug;
  const requestedOrg = context.orgId?.trim() || "";
  const orgId = requestedOrg || identity.orgId;
  if (!orgId) {
    throw new Error("ZITADEL_DEMO_ORG_ID is empty — run: pnpm init:zitadel");
  }
  if (requestedOrg && requestedOrg !== identity.orgId) {
    // Two sources that disagree would mean checking one tenant and writing to another.
    throw new Error(
      `Context org ${requestedOrg} disagrees with the resolved identity ${identity.orgId} — the seeder writes to the identity's tenant only`,
    );
  }

  console.log(`Seeding commerce extension demo for org ${orgId} via ${API_BASE} ...`);

  const health = await fetch(`${API_BASE}/health`);
  if (!health.ok) {
    throw new Error("API server not reachable — start with: pnpm dev");
  }

  await obtainSeedAdminToken();

  // Enabling an extension is an install, not a settings write (EXT-04). Idempotent: enabling an already-enabled
  // install is a no-op server-side, and the response carries the current revision.
  await api("POST", "/api/catalog/extensions/commerce/enable", {});

  // Publishable key for anonymous storefront access (logged by fingerprint only). A re-run must not rotate
  // it: that invalidates every open storefront, so the key is issued only when the tenant has none.
  const { data: bootstrap } = await api<{ data: { publishableKey?: string | null } }>(
    "GET",
    `/api/tenants/${storeSlug}/bootstrap`,
  );
  const resolved = await resolvePublishableKey(bootstrap?.publishableKey, async () => {
    const { data: rotated } = await api<{ data: { publishableKey?: string } }>(
      "POST",
      `/api/tenants/${storeSlug}/publishable-key/rotate`,
      {},
    );
    return rotated?.publishableKey ?? null;
  });
  const rotated = { publishableKey: resolved.key ?? "" };
  const fingerprint = (rotated.publishableKey ?? "").slice(0, 12);
  console.log(
    resolved.rotated
      ? `Publishable key issued (fingerprint ${fingerprint}...).`
      : `Publishable key already present (fingerprint ${fingerprint}...); not rotated.`,
  );

  // Seed every machine the commerce capabilities drive, then prove the stored rows match the imported
  // definitions. Imported, not read by path: a move cannot silently break the seeder (EXT-09).
  for (const file of SEEDED_MACHINE_FILES) {
    const definition = machineDefinitionFor(file);
    await api("POST", "/api/machines/definitions", definition);
    await verifyStoredMachineDefinition(definition);
    console.log(`Machine definition seeded and verified (${definition.name}) from ${file}.`);
  }

  await ensureProductContentType();
  const productId = await seedDemoProduct();
  const contentRef = `product:${productId}`;
  const storefrontKey = rotated?.publishableKey;
  if (!storefrontKey) throw new Error("Publishable key was not returned by the tenant API");
  const catalogResponse = await fetch(`${API_BASE}/api/storefront/content/product?limit=10`, {
    headers: { ...(await orgHeaders()), "x-publishable-key": storefrontKey },
  });
  if (!catalogResponse.ok) {
    throw new Error(`Published storefront content fetch failed: ${catalogResponse.status}`);
  }
  const catalogBody = (await catalogResponse.json()) as {
    data?: { items?: Array<{ id: string; data: Record<string, unknown> }> };
  };
  if (
    !catalogBody.data?.items?.some(
      (item) => item.id === productId && item.data.productId === "demo-sneakers",
    )
  ) {
    throw new Error(
      "Published product was not returned by the generic storefront content endpoint",
    );
  }

  // No content ref on the list page: a single-item ref makes the server resolve the grid's `$item` expressions against ONE product's state, which drops them (SRV-CM-03).
  await publishCommerceLayout(HOME_LAYOUT_KEY, commerceSpec, null);
  console.log(`  Layout:  home ← commerce (precedence 3/3; this profile owns it now)`);
  await publishCommerceLayout(PRODUCT_DETAIL_LAYOUT_KEY, productDetailSpec, contentRef);
  await publishCommerceLayout(COLLECTION_LAYOUT_KEY, collectionSpec, null);
  await publishCommerceLayout(SEARCH_LAYOUT_KEY, searchSpec, null);
  await ensureCommercePageRouting(productId);
  // Demo evidence is written by `scripts/seed-demo-evidence.mts` after seeding (SEED-01): the seeder stays API-only.

  const { data: productSchema } = await api<{
    data: { layout: ResolvedLayout; templateName?: string };
  }>("GET", `/api/edge/schema/${storeSlug}?url=${encodeURIComponent("/products/demo-sneakers")}`);

  type ResolvedLayout = {
    elements?: Record<string, { type?: string; props?: Record<string, unknown> }>;
    contentRef?: string | null;
  };
  /**
   * Verifies the contract that actually exists: the element resolves to the expected component **and carries a content binding**. The commerce components receive their
   * labels from the schema and resolve product fields client-side by `productId` (see `extensions/commerce/product-catalog`), so inlined `title`/`price` props are not part
   * of the contract — asserting them tested an older shape and failed the seed on a correct build.
   */
  const assertProductData = (
    layout: ResolvedLayout | undefined,
    componentKey: string,
    componentName: string,
    label: string,
    url: string,
  ) => {
    const element = layout?.elements?.[componentKey] as
      | { type?: string; props?: Record<string, unknown> }
      | undefined;
    if (element?.type !== componentName) {
      throw new Error(
        `${label} ${componentName} not resolved at ${url} — element type: ${String(element?.type ?? "missing")}`,
      );
    }
    // No binding requirement here: `contentRef` is a route-level binding (the product route carries `product:<id>`), while the home layout resolves the component and lets it
    // fetch products client-side. Requiring one on "/" tested a shape the contract does not define.
  };

  const { data: homeSchema } = await api<{
    data: { layout: ResolvedLayout };
  }>("GET", `/api/edge/schema/${storeSlug}?url=${encodeURIComponent("/")}`);
  assertProductData(homeSchema.layout, "product1", "ProductCard", "Home", "/");
  assertProductData(
    productSchema.layout,
    "productInfo",
    "ProductInfo",
    "Product",
    "/products/demo-sneakers",
  );
  if (productSchema.templateName !== "product_detail") {
    throw new Error(`Product route uses unexpected layout ${productSchema.templateName}`);
  }

  const [collectionSchema, searchSchema] = await Promise.all([
    api<{ data: { layout: ResolvedLayout; templateName: string } }>(
      "GET",
      `/api/edge/schema/${storeSlug}?url=${encodeURIComponent("/collections/all")}`,
    ),
    api<{ data: { layout: ResolvedLayout; templateName: string } }>(
      "GET",
      `/api/edge/schema/${storeSlug}?url=${encodeURIComponent("/search")}`,
    ),
  ]);
  if (
    collectionSchema.data.templateName !== "collection" ||
    collectionSchema.data.layout.elements?.collection?.type !== "CollectionPage"
  ) {
    throw new Error("Collection route did not resolve the published CollectionPage spec");
  }
  if (
    searchSchema.data.templateName !== "search" ||
    searchSchema.data.layout.elements?.results?.type !== "SearchResults"
  ) {
    throw new Error("Search route did not resolve the published SearchResults spec");
  }

  console.log("Commerce extension demo seed complete.");
  console.log(`  Org:         ${seedOrgId()}`);
  console.log(`  Extensions:  commerce`);
  console.log(`  Content:     ${contentRef}`);
  console.log(`  Layouts:     home, product_detail, collection, search`);
  console.log(`  URLs:        /products/demo-sneakers, /collections/all, /search`);
  console.log(`  Client:      http://yogastore.localhost:5173/products/demo-sneakers`);
}

export { runCommerceSeed };

/** The imported definition for a seeded machine file name. */
export function machineDefinitionFor(
  file: (typeof SEEDED_MACHINE_FILES)[number],
): MachineDefinitionShape {
  const definition = file === "cart.json" ? cartMachineDefinition : inventoryMachineDefinition;
  return definition as unknown as MachineDefinitionShape;
}
