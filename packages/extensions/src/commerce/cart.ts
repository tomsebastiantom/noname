import { storeSlugFromHost } from "@noname/shared";
import { extensionFetch } from "../shared/fetch";

const STORAGE_TOKEN = "noname:access_token";
const CART_INSTANCE_KEY = "noname:cart_instance_id";
const CART_GUEST_KEY = "noname:cart_guest";

const PUBLISHABLE_KEY_KEY = "noname:publishable_key";

function authHeaders(): HeadersInit {
  const token = sessionStorage.getItem(STORAGE_TOKEN);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    return headers;
  }
  // Anonymous storefront calls carry the store's publishable key (cached from
  // the public catalog manifest). No key = no anonymous surface (401).
  const storeKey = sessionStorage.getItem(PUBLISHABLE_KEY_KEY);
  if (storeKey) headers["x-publishable-key"] = storeKey;
  return headers;
}

/** Fetches + caches the store's publishable key from the public boot document. */
export async function getPublishableKey(force = false): Promise<string | null> {
  const cached = sessionStorage.getItem(PUBLISHABLE_KEY_KEY);
  if (cached && !force) return cached;
  if (force) sessionStorage.removeItem(PUBLISHABLE_KEY_KEY);
  // One implementation of "which tenant is this host" (SHD-02): the hand split turned `www`/`api`/`localhost` into slugs and dropped the port.
  const slug = storeSlugFromHost(window.location.hostname);
  if (!slug) return null;
  try {
    const res = await extensionFetch(`/api/tenants/${encodeURIComponent(slug)}/bootstrap`);
    const body = (await res.json()) as { data?: { publishableKey?: string | null } };
    const key = body.data?.publishableKey ?? null;
    if (key) sessionStorage.setItem(PUBLISHABLE_KEY_KEY, key);
    return key;
  } catch {
    return null;
  }
}

interface CartItem {
  productId: string;
  quantity: number;
}

interface ApiEnvelope<T> {
  data?: T;
}

export interface StateMachineInstance {
  id: string;
  currentState: string;
  /** Optimistic-concurrency revision; a mutation states the one it was computed from (EXT-07). */
  revision?: number;
  context: { items?: CartItem[]; total?: number; currency?: string };
}

export class CartRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  const body = (await res.json()) as ApiEnvelope<T> & { error?: string };
  if (!res.ok) {
    throw new CartRequestError(res.status, body.error ?? `Request failed (${res.status})`);
  }
  if (body.data === undefined) {
    throw new Error("Missing response data");
  }
  return body.data;
}

let merging = false;

export async function getOrStartCart(): Promise<string> {
  // Lazy merge: covers logins that happened while this module wasn't loaded
  // (e.g. /login page without the commerce registry).
  if (!merging && sessionStorage.getItem(STORAGE_TOKEN) && sessionStorage.getItem(CART_GUEST_KEY)) {
    merging = true;
    try {
      await mergeGuestCartOnLogin();
    } finally {
      merging = false;
    }
  }
  const existing = sessionStorage.getItem(CART_INSTANCE_KEY);
  if (existing) return existing;

  const guest = !sessionStorage.getItem(STORAGE_TOKEN);
  if (guest) {
    // Prime the publishable key cache so anonymous calls carry it.
    await getPublishableKey();
  }
  let res = await extensionFetch("/api/runtime/cart/start", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ context: { items: [], total: 0, currency: "cad" } }),
  });
  if (guest && res.status === 401) {
    await getPublishableKey(true);
    res = await extensionFetch("/api/runtime/cart/start", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ context: { items: [], total: 0, currency: "cad" } }),
    });
  }
  const instance = await parseJson<StateMachineInstance>(res);
  sessionStorage.setItem(CART_INSTANCE_KEY, instance.id);
  if (guest) sessionStorage.setItem(CART_GUEST_KEY, "1");
  return instance.id;
}

/**
 * Claim the guest cart for the signed-in user: a single atomic `claim`
 * transition stamps `ownerUserId` — no copy, no double-count on retry.
 * The guest flag clears only after success, so a post-login navigation that
 * unloads the page mid-merge simply retries on next cart interaction.
 * Same-tab only — guest id + token share sessionStorage.
 */
export async function mergeGuestCartOnLogin(): Promise<void> {
  if (!sessionStorage.getItem(CART_GUEST_KEY)) return;
  const guestId = sessionStorage.getItem(CART_INSTANCE_KEY);
  if (!guestId) {
    sessionStorage.removeItem(CART_GUEST_KEY);
    return;
  }
  const currentRes = await extensionFetch(`/api/runtime/cart/${guestId}`, {
    headers: authHeaders(),
  });
  const current = await parseJson<StateMachineInstance>(currentRes);
  if (current.currentState !== "active") {
    sessionStorage.removeItem(CART_GUEST_KEY);
    return;
  }
  const res = await extensionFetch(`/api/runtime/cart/${guestId}/claim`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({}),
  });
  await parseJson<StateMachineInstance>(res);
  sessionStorage.removeItem(CART_GUEST_KEY);
}

export async function getCart(): Promise<StateMachineInstance> {
  const id = await getOrStartCart();
  let res = await extensionFetch(`/api/runtime/cart/${id}`, { headers: authHeaders() });
  if (res.status === 401) {
    sessionStorage.removeItem(CART_INSTANCE_KEY);
    sessionStorage.removeItem(CART_GUEST_KEY);
    if (!sessionStorage.getItem(STORAGE_TOKEN)) await getPublishableKey(true);
    const freshId = await getOrStartCart();
    res = await extensionFetch(`/api/runtime/cart/${freshId}`, { headers: authHeaders() });
  }
  return parseJson<StateMachineInstance>(res);
}

export async function checkout(): Promise<void> {
  const cart = await getCart();
  const key = crypto.randomUUID();
  const res = await extensionFetch("/api/capabilities/commerce.checkout", {
    method: "POST",
    headers: { ...authHeaders(), "Idempotency-Key": key },
    body: JSON.stringify({
      input: {
        instanceId: cart.id,
        integrationId: "stripe",
        metadata: {
          successUrl: `${window.location.origin}/?checkout=success`,
          cancelUrl: `${window.location.origin}/?checkout=cancelled`,
        },
      },
    }),
  });
  const result = await parseJson<{ redirectUrl: string }>(res);
  window.location.assign(result.redirectUrl);
}

async function saveCartItems(
  instanceId: string,
  items: CartItem[],
  currency: string,
  expectedRevision: number,
): Promise<void> {
  const res = await extensionFetch(`/api/runtime/cart/${instanceId}/addToCart`, {
    method: "POST",
    headers: authHeaders(),
    // The revision is what makes this a delta rather than an overwrite: a stale one is refused, not applied.
    body: JSON.stringify({ items, currency, expectedRevision }),
  });
  const updated = await parseJson<StateMachineInstance>(res);
  if (!Array.isArray(updated.context.items)) throw new Error("Cart update failed");
}

export async function addProductToCart(
  productId: string,
  quantity: number,
  currency = "CAD",
): Promise<void> {
  if (!productId.trim() || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    throw new Error("Invalid cart quantity");
  }
  const normalizedCurrency = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalizedCurrency)) throw new Error("Invalid product currency");
  const cart = await getCart();
  if (cart.currentState !== "active") throw new Error("Cart is not editable");
  const items = Array.isArray(cart.context.items) ? cart.context.items : [];
  const cartCurrency = (cart.context.currency ?? "CAD").toUpperCase();
  if (items.length > 0 && cartCurrency !== normalizedCurrency) {
    throw new Error("A cart can contain products in one currency");
  }
  const existingQuantity = items
    .filter((item) => item.productId === productId)
    .reduce((total, item) => total + item.quantity, 0);
  const retained = items.filter((item) => item.productId !== productId);
  retained.push({ productId, quantity: Math.min(999, existingQuantity + quantity) });
  await saveCartItems(cart.id, retained, normalizedCurrency, cart.revision ?? 1);
}

export async function setCartItemQuantity(productId: string, quantity: number): Promise<void> {
  if (!productId.trim() || !Number.isInteger(quantity) || quantity < 0 || quantity > 999) {
    throw new Error("Invalid cart quantity");
  }
  const cart = await getCart();
  if (cart.currentState !== "active") throw new Error("Cart is not editable");
  const previous = Array.isArray(cart.context.items) ? cart.context.items : [];
  const retained = previous.filter((item) => item.productId !== productId);
  if (quantity > 0) retained.push({ productId, quantity });
  await saveCartItems(
    cart.id,
    retained,
    (cart.context.currency ?? "CAD").toUpperCase(),
    cart.revision ?? 1,
  );
}
