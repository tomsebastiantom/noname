import { addProductToCart, checkout, mergeGuestCartOnLogin, setCartItemQuantity } from "./cart";
import {
  cancelCommerceOrder,
  fetchCommerceOrder,
  fetchCommerceOrders,
  fulfillCommerceOrder,
  refundCommerceOrder,
} from "./orders-admin-api";
import { cacheProduct } from "./product-catalog";
import { fetchPublishedContent } from "./product-content-api";

type ListingPageAction = "reset" | "next" | "previous";

type ListingRequest = {
  listingKey: string;
  contentType: string;
  collectionSlug: string | null;
  query: string | null;
  locale: string | null;
  limit: number;
  /** Page cursor for this request: null for the first page, otherwise a previous `nextCursor`. */
  cursor: string | null;
  pageAction: ListingPageAction;
  productIdField: string;
  titleField: string;
  priceField: string;
  imageField: string;
  descriptionField: string;
  currency: string;
};

type ListingPatch = Record<string, unknown>;
type ListingSetState = (
  updater: (previous: Record<string, unknown>) => Record<string, unknown>,
) => void;

/**
 * How many listings the page keeps entry state for. Matches the product cache: one number to reason about instead of two, and far more than a visitor can browse
 * before the oldest entries stop mattering.
 */
const MAX_LISTED_LISTINGS = 500;

/** Latest request per listing, so a superseded search/page response can never paint stale items. */
const listingRequestSeq = new Map<string, number>();

function withListingState(
  previous: Record<string, unknown>,
  listingKey: string,
  patch: ListingPatch,
): Record<string, unknown> {
  const current = previous.commerceListings;
  const listings =
    current && typeof current === "object" ? (current as Record<string, unknown>) : {};
  const entry = listings[listingKey];
  const priorEntry = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};

  // Re-insert the touched key so the object's insertion order records recency, then drop the oldest entries past the cap. Without this, a long browse kept one
  // entry per distinct listing for the lifetime of the tab (EXT-11).
  const next: Record<string, unknown> = { ...listings };
  delete next[listingKey];
  next[listingKey] = { ...priorEntry, ...patch };
  const keys = Object.keys(next);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_LISTED_LISTINGS))) {
    delete next[stale];
  }

  return { ...previous, commerceListings: next };
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function priceValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export const commerceActions = {
  addToCart: async (params: unknown) => {
    const {
      productId,
      quantity = 1,
      currency = "CAD",
    } = params as {
      productId: string;
      quantity?: number;
      currency?: string;
    };
    await addProductToCart(productId, quantity, currency);
  },
  updateCartItem: async (params: unknown) => {
    const { productId, quantity } = params as { productId: string; quantity: number };
    await setCartItemQuantity(productId, quantity);
  },
  /** Also wired as the platform `onLogin` lifecycle — invocable by name too. */
  mergeGuestCart: async () => {
    await mergeGuestCartOnLogin();
  },
  checkout: async () => {
    await checkout();
  },
  loadPublishedContent: async (params: unknown, setState: ListingSetState) => {
    const request = params as ListingRequest;
    const token = (listingRequestSeq.get(request.listingKey) ?? 0) + 1;
    listingRequestSeq.set(request.listingKey, token);
    setState((previous) =>
      withListingState(previous, request.listingKey, {
        request,
        loading: true,
        error: null,
      }),
    );
    try {
      const page = await fetchPublishedContent({
        type: request.contentType,
        locale: request.locale ?? undefined,
        collectionSlug: request.collectionSlug,
        query: request.query ?? undefined,
        limit: request.limit,
        cursor: request.cursor,
      });
      const items = page.items.map((item) => {
        const productId = stringValue(item.data[request.productIdField], item.id);
        const title = stringValue(item.data[request.titleField], productId);
        const price = priceValue(item.data[request.priceField]);
        const imageValue = item.data[request.imageField];
        const image = typeof imageValue === "string" ? imageValue : null;
        const rawCurrency = stringValue(item.data.currency, request.currency).toUpperCase();
        const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : request.currency;
        if (price !== null) cacheProduct({ productId, title, price, currency, image });
        return {
          id: item.id,
          data: item.data,
          productId,
          title,
          price,
          currency,
          image,
          description: item.data[request.descriptionField] ?? null,
        };
      });
      setState((previous) =>
        listingRequestSeq.get(request.listingKey) !== token
          ? previous
          : (() => {
              const listings = previous.commerceListings as
                | Record<string, Record<string, unknown>>
                | undefined;
              const prior = listings?.[request.listingKey] ?? {};
              const priorPrevious = Array.isArray(prior.previousCursors)
                ? (prior.previousCursors as Array<string | null>)
                : [];
              const priorCurrent =
                typeof prior.currentCursor === "string" ? prior.currentCursor : null;
              const previousCursors =
                request.pageAction === "reset"
                  ? []
                  : request.pageAction === "next"
                    ? [...priorPrevious, priorCurrent]
                    : priorPrevious.slice(0, -1);
              return withListingState(previous, request.listingKey, {
                request: { ...request, locale: page.locale },
                items,
                loading: false,
                error: null,
                nextCursor: page.nextCursor,
                currentCursor: request.cursor,
                previousCursors,
              });
            })(),
      );
    } catch (err) {
      setState((previous) =>
        listingRequestSeq.get(request.listingKey) !== token
          ? previous
          : withListingState(
              previous,
              request.listingKey,
              request.pageAction === "reset"
                ? {
                    request,
                    items: [],
                    loading: false,
                    error: err instanceof Error ? err.message : "Could not load content",
                    nextCursor: null,
                    currentCursor: null,
                    previousCursors: [],
                  }
                : {
                    loading: false,
                    error: err instanceof Error ? err.message : "Could not load content",
                  },
            ),
      );
    }
  },
  loadOrdersAdmin: async (input?: Parameters<typeof fetchCommerceOrders>[0]) =>
    fetchCommerceOrders(input),
  loadOrderDetail: async ({ orderId }: { orderId: string }) => fetchCommerceOrder(orderId),
  cancelOrder: async (input: Parameters<typeof cancelCommerceOrder>[0]) =>
    cancelCommerceOrder(input),
  fulfillOrder: async (input: Parameters<typeof fulfillCommerceOrder>[0]) =>
    fulfillCommerceOrder(input),
  refundOrder: async (input: Parameters<typeof refundCommerceOrder>[0]) =>
    refundCommerceOrder(input),
};

export type StorefrontListingState = {
  request: ListingRequest;
  items: Array<{
    id: string;
    data: Record<string, unknown>;
    productId: string;
    title: string;
    price: number | null;
    currency: string;
    image: string | null;
    description: unknown;
  }>;
  loading: boolean;
  error: string | null;
  /** Opaque continuation from the server; null only on the final page. */
  nextCursor: string | null;
  /** The cursor this page was fetched with (null for page 1). */
  currentCursor: string | null;
  /** Saved cursors for earlier pages, managed by the action on Next/Previous/reset. */
  previousCursors: Array<string | null>;
};

/** Test seam for the state bound: asserts the cap without rendering components. */
export { withListingState as withListingStateForTest };
