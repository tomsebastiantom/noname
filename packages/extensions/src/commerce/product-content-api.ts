import { storefrontContentRouteTable } from "@noname/contracts";
import { extensionFetch } from "../shared/fetch";
import { getPublishableKey } from "./cart";

export type PublishedContentItem = {
  id: string;
  data: Record<string, unknown>;
};

/** Standard storefront page: `nextCursor` is null only on the final page. */
export type PublishedContentPage = {
  items: PublishedContentItem[];
  nextCursor: string | null;
  locale: string;
};

export async function fetchPublishedContent(input: {
  type: string;
  locale?: string;
  collectionSlug?: string | null;
  query?: string;
  limit?: number;
  /** Opaque forward cursor returned as `nextCursor` by the previous page; null/omitted reads the first page. */
  cursor?: string | null;
}): Promise<PublishedContentPage> {
  const publishableKey = await getPublishableKey();
  if (!publishableKey) throw new Error("Storefront content is unavailable");

  const params = new URLSearchParams();
  if (input.locale) params.set("locale", input.locale);
  if (input.collectionSlug) params.set("collection", input.collectionSlug);
  if (input.query?.trim()) params.set("q", input.query.trim());
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.cursor) params.set("cursor", input.cursor);

  const encodedParams = params.toString();
  const query = encodedParams ? `?${encodedParams}` : "";
  const path = storefrontContentRouteTable.list.path.replace(
    ":type",
    encodeURIComponent(input.type),
  );
  const response = await extensionFetch(`${path}${query}`, {
    headers: { "x-publishable-key": publishableKey },
  });
  const body = (await response.json()) as { data?: PublishedContentPage; error?: string };
  if (!response.ok || !body.data) {
    throw new Error(body.error ?? `Could not load content (${response.status})`);
  }
  return body.data;
}
