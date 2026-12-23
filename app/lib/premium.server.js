// Talks to the Premium Apparel API and saves what it finds in our database.
// ".server.js" means this file only ever runs on the server (never in the browser),
// so it is safe to use the Premium token here.
//
// SAFETY: this file only sends GET requests. Premium's write endpoints
// (for example POST /v1/orders) place REAL orders, so premiumGet() refuses anything else.
import prisma from "../db.server";
import { catalogueByStyle } from "./premium-catalogue.js";
import {
  resolvePremiumToken,
  tokenFingerprint,
} from "./premium-token.server.js";

const BASE_URL = "https://api.premiumapparel.co.nz";
const CATALOGUE_CACHE_MS = 5 * 60 * 1000; // keep the downloaded catalogue for 5 minutes
const REQUEST_TIMEOUT_MS = 30_000; // the full catalogue is ~1.8 MB, give it time
const RETRIES = 3; // after the first try: wait 1s, 2s, 4s

// ---------- small helpers ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Premium sends prices like "34.950000000000003". Turn that into "34.95".
export function roundToCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return (Math.round(number * 100) / 100).toFixed(2);
}

// The token for this shop: saved in Settings (encrypted) first, then .env, else none.
// Without a token Premium returns RRP incl. GST. Returns { token, source }.
export async function getPremiumToken(shop) {
  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  return resolvePremiumToken(settings);
}

// Like getPremiumToken, but STOPS when there is no token. Without a token Premium only
// returns its public RRP prices (incl. GST); using those as our cost would make every
// Shopify price far too high. Used by Fetch, Sync and Import.
export async function requirePremiumToken(shop) {
  const resolved = await getPremiumToken(shop);
  if (!resolved.token) {
    throw new Error(
      "No Premium token is set. Without it Premium only gives RRP prices (incl. GST), which would make " +
        "every price wrong, so nothing was changed. Save the token in Settings first.",
    );
  }
  return resolved;
}

// Read-only check that Premium accepts a token (or works without one).
// Returns { ok, message }. The message never contains the token.
// F4, like Trends' "Test connection with a product code": staff may type any style code.
export async function testPremiumToken(token, style = "101CVC") {
  const code = /^[A-Z0-9][A-Z0-9-]{0,19}$/.test(String(style).toUpperCase())
    ? String(style).toUpperCase()
    : "101CVC";
  try {
    const data = await premiumGet(
      `/v1/prices?style=${encodeURIComponent(code)}`,
      { token },
    );
    const count = data?.count ?? 0;
    return {
      ok: true,
      message: token
        ? `Premium accepted the token (${count} prices returned for style ${code}${count ? "" : ": not in Premium's catalogue?"}).`
        : "Connected without a token: Premium returns public RRP prices (incl. GST).",
    };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

// ---------- the only way this app calls Premium ----------

// GET a Premium path, e.g. premiumGet("/v1/products", { token }).
// Retries when Premium is busy (503 / other 5xx) or the network fails.
export async function premiumGet(path, { method = "GET", token = null } = {}) {
  if (method !== "GET") {
    throw new Error(
      "Only GET requests to Premium are allowed (orders there are real).",
    );
  }

  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  let lastError;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt > 0) await sleep(1000 * 2 ** (attempt - 1));
    try {
      const response = await fetch(`${BASE_URL}${path}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.ok) return await response.json();

      // 5xx = Premium is busy or timed out upstream → try again.
      // 4xx = our request is wrong (bad token, bad filter) → trying again won't help.
      lastError = new Error(
        response.status === 401
          ? `Premium rejected the token (401 invalid or expired) for ${path}. Check the token in Settings or .env.`
          : `Premium replied ${response.status} for ${path}`,
      );
      if (response.status < 500) break;
    } catch (error) {
      // Network error or our own timeout. Never include headers here (they hold the token).
      lastError = new Error(
        `Could not reach Premium for ${path}: ${error.message}`,
      );
    }
  }
  throw lastError;
}

// ---------- catalogue ----------

// One cached catalogue per token (keyed by a fingerprint, never the token itself),
// so RRP prices and account prices can never be mixed up.
const catalogueCache = new Map(); // fingerprint → { at, byStyle }

// Download the full catalogue (Premium can't filter /v1/products by style)
// and return a Map: "101CVC" → style object.
export async function getCatalogue({ token = null, fresh = false } = {}) {
  const key = tokenFingerprint(token);
  const cached = catalogueCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < CATALOGUE_CACHE_MS)
    return cached.byStyle;

  const data = await premiumGet("/v1/products", { token });
  if (!Array.isArray(data?.products)) {
    throw new Error(
      "Premium's catalogue reply did not contain a products list",
    );
  }

  // Picks the full copy when a style is listed twice, and removes supplier notes from the text
  const byStyle = catalogueByStyle(data.products);
  catalogueCache.clear(); // only keep the latest token's catalogue in memory
  catalogueCache.set(key, { at: Date.now(), byStyle });
  return byStyle;
}

// Flatten one style into a simple list of SKUs (one per colour × size).
export function variantsFromStyle(product) {
  const variants = [];
  for (const colour of product.colours ?? []) {
    for (const size of colour.sizes ?? []) {
      if (!size?.sku) continue;
      variants.push({
        sku: String(size.sku).trim(),
        colour: colour.description || colour.name || "",
        size: String(size.size ?? ""),
        cost: roundToCents(size.price) ?? "0.00",
        stock: Math.max(0, Number.parseInt(size.stock, 10) || 0),
      });
    }
  }
  return variants;
}

// ---------- save to the database ----------

// Look up the given styles in Premium's catalogue and save them for this shop.
// Found → FETCHED (or stays IMPORTED). Not found → FAILED.
// F3, like Trends ("inactive at the supplier → Draft"): an IMPORTED style that Premium no longer
// has becomes DISCONTINUED ("Removed by Premium"); it keeps its Shopify link and is returned in
// `discontinued` so the caller sets the Shopify product to DRAFT. Never deleted. If Premium
// brings it back, the next fetch makes it FETCHED and the next import makes it ACTIVE again.
// Returns { fetched, failed, failedStyles, discontinued: [{ style, productId }] }.
export async function fetchStylesFromPremium(shop, styles) {
  const { token } = await requirePremiumToken(shop); // never fetch RRP prices as cost
  const catalogue = await getCatalogue({ token });
  const result = {
    fetched: 0,
    failed: 0,
    failedStyles: [],
    discontinued: [],
    fetchedStyles: [],
  };

  for (const rawStyle of styles) {
    const style = String(rawStyle).trim().toUpperCase();
    const product = catalogue.get(style);

    if (!product) {
      const existing = await prisma.premiumStyle.findUnique({
        where: { shop_style: { shop, style } },
      });
      if (
        existing?.shopifyProductId &&
        ["IMPORTED", "DISCONTINUED"].includes(existing.status)
      ) {
        await prisma.premiumStyle.update({
          where: { id: existing.id },
          data: {
            status: "DISCONTINUED",
            importedAt: new Date(), // re-checked again after 24 h by the catalog job
            lastError: `Removed from Premium's catalogue (checked ${new Date().toISOString().slice(0, 10)}): set to Draft in Shopify. It becomes Active again if Premium brings it back.`,
          },
        });
        result.discontinued.push({
          style,
          productId: existing.shopifyProductId,
        });
        continue;
      }
      await prisma.premiumStyle.upsert({
        where: { shop_style: { shop, style } },
        create: {
          shop,
          style,
          status: "FAILED",
          lastError: "Style not found in Premium's catalogue",
        },
        update: {
          status: "FAILED",
          lastError: "Style not found in Premium's catalogue",
        },
      });
      result.failed++;
      result.failedStyles.push(style);
      continue;
    }

    try {
      await saveStyle(shop, style, product);
      result.fetched++;
      result.fetchedStyles.push(style); // F6: listed in Activity
    } catch (error) {
      await prisma.premiumStyle
        .update({
          where: { shop_style: { shop, style } },
          data: {
            status: "FAILED",
            lastError: `Could not save: ${error.message}`,
          },
        })
        .catch(() => {});
      result.failed++;
      result.failedStyles.push(style);
    }
  }
  return result;
}

// Save one style and its SKUs in a single transaction (all or nothing).
async function saveStyle(shop, style, product) {
  const variants = variantsFromStyle(product);
  const skus = variants.map((v) => v.sku);

  const existing = await prisma.premiumStyle.findUnique({
    where: { shop_style: { shop, style } },
  });
  // An already-imported style keeps its IMPORTED status; we only refresh its data.
  // A style Premium had removed (DISCONTINUED) and now has again → FETCHED, so the next import
  // updates it and sets it ACTIVE again.
  const status = existing?.status === "IMPORTED" ? "IMPORTED" : "FETCHED";

  const styleData = {
    title: product.title ?? null,
    brand: product.brand ?? null,
    category: product.category ?? null,
    rawJson: JSON.stringify(product),
    status,
    lastError: null,
  };

  await prisma.$transaction([
    prisma.premiumStyle.upsert({
      where: { shop_style: { shop, style } },
      create: { shop, style, ...styleData },
      update: styleData,
    }),
    ...variants.map((v) =>
      prisma.premiumVariant.upsert({
        where: { shop_sku: { shop, sku: v.sku } },
        create: { shop, style, ...v },
        // Keep shopifyVariantId / inventoryItemId: they link to the Shopify product.
        update: {
          style,
          colour: v.colour,
          size: v.size,
          cost: v.cost,
          stock: v.stock,
          removed: false,
        },
      }),
    ),
    // SKUs we saved before that are no longer in the full catalogue: flag, never delete.
    prisma.premiumVariant.updateMany({
      where: { shop, style, sku: { notIn: skus } },
      data: { removed: true, stock: 0 },
    }),
  ]);
}
