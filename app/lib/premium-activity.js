// F6 (Activity like Trends' Sync Activity): the per-item list saved with each run
// (PremiumSyncLog.details, like Trends' detailsJson) and read back for the "View items" pop-up.
// Pure functions, no database or API calls, so they can be tested.

export const MAX_DETAIL_ITEMS = 500; // one run never stores more than this many items

/**
 * One item = { code, title?, action, status: "ok" | "failed", message?, from?, to? }
 *   code   = style code (and SKU for sync items, e.g. "102 · A1022AR-LS")
 *   action = created | updated | fetched | failed | removed_by_premium | stock | price |
 *            discontinued | deleted_in_shopify
 */
export function encodeDetails(items) {
  const list = (items ?? []).filter(Boolean);
  const kept = list.slice(0, MAX_DETAIL_ITEMS);
  return JSON.stringify(
    list.length > kept.length
      ? { items: kept, more: list.length - kept.length }
      : { items: kept },
  );
}

// Safe read: bad or empty JSON → no items (old runs have none).
export function parseDetails(json) {
  if (!json) return { items: [], more: 0 };
  try {
    const data = JSON.parse(json);
    const items = Array.isArray(data)
      ? data
      : Array.isArray(data?.items)
        ? data.items
        : [];
    return {
      items: items.filter((i) => i && typeof i === "object"),
      more: Number(data?.more) || 0,
    };
  } catch {
    return { items: [], more: 0 };
  }
}

/**
 * Sync run: what changed per SKU (stock old → new, cost/price old → new, discontinued).
 * @param {{ sku, data }[]} dbChanges   planSync(...).db
 * @param {Map<string, object>} oldBySku  the PremiumVariant rows before the run
 * @param {(cost) => string|null} priceOf  cost → sell price at the current markup
 */
export function syncDetails(dbChanges, oldBySku, priceOf = () => null) {
  const items = [];
  for (const { sku, data } of dbChanges ?? []) {
    const old = oldBySku?.get(sku) ?? {};
    const code = `${old.style ?? "?"} · ${sku}`;
    const title =
      [old.colour, old.size].filter(Boolean).join(" / ") || undefined;
    if (data.removed === true) {
      items.push({
        code,
        title,
        action: "discontinued",
        status: "ok",
        message: "Removed by Premium: stock set to 0",
      });
    } else if ("stock" in data) {
      items.push({
        code,
        title,
        action: "stock",
        status: "ok",
        from: old.stock ?? null,
        to: data.stock,
      });
    }
    if ("cost" in data) {
      const from = priceOf(old.cost, old.style);
      const to = priceOf(data.cost, old.style);
      items.push({
        code,
        title,
        action: "price",
        status: "ok",
        from: from ? `$${from}` : null,
        to: to ? `$${to}` : null,
        message: `Premium cost $${old.cost ?? "?"} → $${data.cost}`,
      });
    }
  }
  return items;
}

// Fetch / import / catalog runs: one item per style.
export function styleDetails({
  fetched = [],
  failed = [],
  discontinued = [],
  imported = [],
} = {}) {
  return [
    ...fetched.map((code) => ({ code, action: "fetched", status: "ok" })),
    ...discontinued.map((code) => ({
      code,
      action: "removed_by_premium",
      status: "ok",
      message: "Removed from Premium's catalogue: set to Draft in Shopify",
    })),
    ...imported.map((i) => ({
      code: i.style,
      title: i.title,
      action: i.outcome,
      status: "ok",
    })),
    ...failed.map((f) =>
      typeof f === "string"
        ? { code: f, action: "failed", status: "failed" }
        : {
            code: f.style,
            action: "failed",
            status: "failed",
            message: f.message,
          },
    ),
  ];
}

export const ACTION_LABELS = {
  created: "Created in Shopify",
  updated: "Updated in Shopify",
  fetched: "Fetched from Premium",
  failed: "Failed",
  removed_by_premium: "Removed by Premium → Draft",
  stock: "Stock changed",
  price: "Price changed",
  discontinued: "Discontinued",
  deleted_in_shopify: "Deleted in Shopify (skipped)",
  deleted_from_shopify: "Deleted from Shopify by staff",
};
