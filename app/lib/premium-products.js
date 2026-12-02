// F5 (styles page like Trends Products): pure helpers, no API calls, so they can be tested.
import { calculatePrice } from "./premium-pricing.js";

export const STORE_STATUSES = ["ACTIVE", "DRAFT"];

// "active" / "Draft" / anything → "ACTIVE" | "DRAFT" | null
export function parseStoreStatus(value) {
  const s = String(value ?? "")
    .trim()
    .toUpperCase();
  return STORE_STATUSES.includes(s) ? s : null;
}

// Sort order of Premium's size codes, so the pop-up lists S before M before L.
const SIZE_ORDER = [
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "2XL",
  "3XL",
  "4XL",
  "5XL",
  "6XL",
  "7XL",
];
function sizeRank(size) {
  const s = String(size ?? "")
    .toUpperCase()
    .replace(/^L(?=(XXS|XS|S|M|L|XL|\dXL)$)/, ""); // women's LS → S
  const i = SIZE_ORDER.indexOf(s);
  return i === -1 ? 100 : i;
}

/**
 * Variant details pop-up (like Trends' "Details"): one group per colour, sizes in order, with
 * stock, cost (ex GST, admin only) and the sell price at the current markup.
 * @param {object[]} variants  [{ sku, colour, size, cost, stock, removed, shopifyVariantId }]
 * @param {{ rule?: string, percent?: number }} pricing
 * @returns {{ colour: string, stock: number, sizes: object[] }[]}
 */
export function variantDetails(variants, pricing = {}) {
  const groups = new Map();
  for (const v of variants ?? []) {
    const colour = v.colour || "—";
    if (!groups.has(colour)) groups.set(colour, []);
    let price = null;
    try {
      price = calculatePrice(v.cost, pricing.rule ?? "markup", pricing.percent);
    } catch {
      price = null;
    }
    groups.get(colour).push({
      sku: v.sku,
      size: v.size,
      stock: v.removed ? 0 : (v.stock ?? 0),
      cost: v.cost ?? null,
      price,
      removed: Boolean(v.removed),
      linked: Boolean(v.shopifyVariantId),
    });
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([colour, sizes]) => ({
      colour,
      stock: sizes.reduce((n, s) => n + s.stock, 0),
      sizes: sizes.sort(
        (a, b) =>
          sizeRank(a.size) - sizeRank(b.size) || a.size.localeCompare(b.size),
      ),
    }));
}
