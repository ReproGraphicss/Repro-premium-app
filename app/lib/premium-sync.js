// Plans an hourly sync: compares what Premium says changed with what we have saved,
// and returns the list of changes to make. Pure function: no database, no API calls.
//
// Rules (from CLAUDE.md):
//   • only SKUs we have imported into Shopify are touched (the feed has ~15,000 SKUs)
//   • a SKU missing from a `since` reply = unchanged, NOT removed
//   • a SKU in `removed` = discontinued: stock 0 + flag it, never delete it
//   • stock 0 = out of stock, keep the product live
import { calculatePrice, DEFAULT_PERCENT, DEFAULT_RULE, percentFor } from "./premium-pricing.js";

// Premium's `removed` list may hold plain SKU strings or objects with a `sku` field.
function removedSkuSet(removed) {
  const set = new Set();
  for (const entry of removed ?? []) {
    const sku = typeof entry === "string" ? entry : entry?.sku;
    if (sku) set.add(String(sku).trim());
  }
  return set;
}

const toStock = (value) => Math.max(0, Number.parseInt(value, 10) || 0);

function toCost(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? (Math.round(n * 100) / 100).toFixed(2) : null;
}

/**
 * @param {object}   args
 * @param {object[]} args.variants   our PremiumVariant rows for this shop
 * @param {object[]} [args.stockItems]  items from /v1/stock  ({ sku, stock })
 * @param {object[]} [args.priceItems]  items from /v1/prices ({ sku, price })
 * @param {Array}    [args.removed]     `removed` from either feed (discontinued SKUs)
 * @param {object}   [args.pricing]     { rule, percent } from Settings
 * @param {Map}      [args.percentByStyle] style → its own markup % (per-style markup; missing = Settings)
 * @param {boolean}  [args.repriceAll]  true = send every imported price again
 *                                      (for "markup changed in Settings", later)
 * @param {boolean}  [args.resendAll]   true = "Full check": send stock AND price for every
 *                                      imported SKU in the feed, even if our database already
 *                                      matches (fixes edits made directly in Shopify)
 * @returns {{ stock: object[], prices: object[], db: object[], summary: object }}
 *   stock:  [{ sku, inventoryItemId, quantity }]                 → Shopify inventory
 *   prices: [{ sku, productId, variantId, inventoryItemId, cost, price }] → Shopify prices
 *   db:     [{ sku, data }]                                         → PremiumVariant updates
 */
export function planSync({
  variants,
  stockItems = [],
  priceItems = [],
  removed = [],
  pricing = {},
  percentByStyle = new Map(),
  repriceAll = false,
  resendAll = false,
}) {
  if (resendAll) repriceAll = true;
  const rule = pricing.rule || DEFAULT_RULE;
  const percent = pricing.percent ?? DEFAULT_PERCENT;

  // Only SKUs that are linked to a Shopify variant
  const ours = new Map(
    (variants ?? []).filter((v) => v.shopifyVariantId && v.inventoryItemId).map((v) => [v.sku, v]),
  );

  const newStock = new Map();
  for (const item of stockItems) if (ours.has(item?.sku)) newStock.set(item.sku, toStock(item.stock));

  const newCost = new Map();
  for (const item of priceItems) {
    const cost = toCost(item?.price);
    if (ours.has(item?.sku) && cost) newCost.set(item.sku, cost); // ignore missing/zero prices
  }

  const gone = removedSkuSet(removed);

  const stock = [];
  const prices = [];
  const db = [];
  const summary = { checked: ours.size, stockChanged: 0, pricesChanged: 0, discontinued: 0, skipped: 0 };

  for (const [sku, v] of ours) {
    const data = {};

    // Stock
    if (gone.has(sku)) {
      if (!v.removed || v.stock !== 0) summary.discontinued++;
      if (v.stock !== 0 || resendAll) stock.push({ sku, inventoryItemId: v.inventoryItemId, quantity: 0 });
      if (!v.removed) data.removed = true;
      if (v.stock !== 0) data.stock = 0;
    } else if (newStock.has(sku)) {
      const quantity = newStock.get(sku);
      const changed = quantity !== v.stock || v.removed;
      if (changed || resendAll) stock.push({ sku, inventoryItemId: v.inventoryItemId, quantity });
      if (changed) {
        data.stock = quantity;
        if (v.removed) data.removed = false; // back in Premium's feed
        summary.stockChanged++;
      }
    }

    // Price (cost + markup). Discontinued SKUs keep their last price.
    if (!gone.has(sku)) {
      const cost = newCost.get(sku) ?? v.cost;
      const costChanged = newCost.has(sku) && newCost.get(sku) !== v.cost;
      if (costChanged || repriceAll) {
        try {
          prices.push({
            sku,
            productId: v.shopifyProductId ?? null,
            variantId: v.shopifyVariantId,
            inventoryItemId: v.inventoryItemId,
            cost,
            price: calculatePrice(cost, rule, percentFor(percentByStyle.get(v.style), percent)),
          });
          if (costChanged) {
            data.cost = cost;
            summary.pricesChanged++; // only real cost changes; re-sent prices aren't "changes"
          }
        } catch {
          summary.skipped++; // bad cost: never send a $0 price
        }
      }
    }

    if (Object.keys(data).length) db.push({ sku, data });
  }

  return { stock, prices, db, summary };
}
