// Turns one saved Premium style (PremiumStyle + its PremiumVariant rows) into the
// input for Shopify's `productSet` mutation. Pure function: no database, no API calls.
//
// IMPORTANT – how productSet treats lists (variants, metafields, files, tags):
// Shopify makes the product match the list EXACTLY and deletes anything missing.
// So:
//   • we always send EVERY variant (including discontinued ones) with its existing ID,
//     so a second import updates instead of deleting/duplicating;
//   • like the Trends app (F1, 1 Dec 2026), every import re-sends title, handle,
//     description, vendor, product type, status and tags (staff edits to those are replaced);
//   • files (photos), metafields and the template are sent on the FIRST import only;
//   • variant metafields are never sent here (they would replace the variant's other
//     fields, e.g. custom.variant_images): premium.sku is set with metafieldsSet afterwards.
// Variant SKU = the style code (like the live AS Colour product); Premium's own SKU goes in
// the hidden premium.sku variant field. Cost goes only on the inventory item (admin-only).
import { calculatePrice, DEFAULT_PERCENT, DEFAULT_RULE } from "./premium-pricing.js";
import { PREMIUM_TAG, VENDOR, sizeLabels, productHandle, productTags } from "./premium-naming.js";
import { cleanPhotoUrls } from "./premium-photos.js";

export { PREMIUM_TAG };
export const STYLE_METAFIELD = { namespace: "premium", key: "style" };
// Shopify can only look products up by a "custom ID" metafield of type `id`
// (automatically unique, so two products can never share a style code).
export const STYLE_METAFIELD_TYPE = "id";
const COLOUR = "Colour";
const SIZE = "Size";

// Shopify trims option names it saves (" Safety Yellow / Black" → "Safety Yellow / Black",
// R482X; "White / Black Mesh " → UC25600), so colour names are tidied the same way BEFORE
// sending: otherwise the variants can't be matched back to their Premium SKU (10 Dec 2026).
export const tidyName = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

// sku → details that only live in the raw Premium JSON (colour code, barcode, image)
function skuDetailsFromRaw(raw) {
  const details = new Map();
  for (const colour of raw?.colours ?? []) {
    for (const size of colour.sizes ?? []) {
      if (!size?.sku) continue;
      details.set(String(size.sku).trim(), {
        colourCode: colour.name || "",
        colourName: tidyName(colour.description || colour.name || ""),
        barcode: size.barcode ? String(size.barcode).trim() : "",
        image: cleanPhotoUrls(colour.images)[0] || null,
      });
    }
  }
  return details;
}

// Premium's own order of colours and sizes, so options appear the same way as in their catalogue
function orderFromRaw(raw) {
  const colours = [];
  const sizes = [];
  for (const colour of raw?.colours ?? []) {
    const name = tidyName(colour.description || colour.name);
    if (name && !colours.includes(name)) colours.push(name);
    for (const size of colour.sizes ?? []) {
      if (size?.size && !sizes.includes(String(size.size))) sizes.push(String(size.size));
    }
  }
  return { colours, sizes };
}

// A real GTIN is 8, 12, 13 or 14 digits AND its last digit is the GS1 check digit
// (weights 3,1,3,1… from the right). Shopify refuses a GTIN whose check digit is wrong, and
// ~1,900 Premium barcodes (35 styles, e.g. 711 "00821780033303") have a wrong one (3 Dec 2026).
export function isValidGtin(value) {
  if (!/^(\d{8}|\d{12,14})$/.test(value)) return false;
  const digits = [...value].map(Number);
  const check = digits.pop();
  const sum = digits
    .reverse()
    .reduce((total, d, i) => total + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

// Only label a barcode as GTIN when it really is one. Others (letters, e.g. "10W8J2LSM0",
// or a wrong check digit) are kept, without a type, so the import still works.
function barcodeInput(value) {
  return isValidGtin(value) ? { value, type: "GTIN" } : { value };
}

// Premium's product code of a SKU: "A50002SAOS-4XL" → "A50002SAOS"
const productCodeOf = (sku) => String(sku).replace(/-[^-]*$/, "");

// Premium sometimes lists two SKUs with the same colour AND size in one style (4 Dec 2026:
// 53 styles, e.g. RDTORG = 4 towels all "Grey/Blue · Uni"; 5000 Sand has two 4XL SKUs).
// Shopify needs every Colour × Size to be unique, so: per colour, Premium's product codes are
// grouped; the biggest group keeps the plain colour name, groups that clash with sizes already
// taken get their code added ("Sand (A50002SAOS)"). Every SKU is kept. Styles without a clash
// get exactly the labels they had before.
function clashFreeColourLabels(variants, baseLabel) {
  const byColour = new Map(); // base label → Map(product code → SKU rows), in Premium's order
  for (const v of variants) {
    const base = baseLabel(v);
    if (!byColour.has(base)) byColour.set(base, new Map());
    const groups = byColour.get(base);
    const code = productCodeOf(v.sku);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(v);
  }
  const labelBySku = new Map();
  for (const [base, groups] of byColour) {
    const taken = new Set();
    const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length); // stable
    for (const [code, rows] of ordered) {
      const clashes = rows.some((v) => taken.has(String(v.size).trim()));
      const label = clashes ? `${base} (${code})` : base;
      if (!clashes) rows.forEach((v) => taken.add(String(v.size).trim()));
      rows.forEach((v) => labelBySku.set(v.sku, label));
    }
  }
  return (v) => labelBySku.get(v.sku) ?? baseLabel(v);
}

const unique = (list) => [...new Set(list)];
const sortBy = (order) => (a, b) => {
  const ia = order.indexOf(a);
  const ib = order.indexOf(b);
  return (ia === -1 ? 9999 : ia) - (ib === -1 ? 9999 : ib);
};

/**
 * @param {object}  args
 * @param {object}  args.style            PremiumStyle row (needs style, title, brand, category, rawJson)
 * @param {object[]} args.variants        PremiumVariant rows for that style
 * @param {object}  [args.pricing]        { rule: "markup" | "margin", percent: 40 }
 * @param {string}  [args.locationId]     existing stock location GID (Settings, or primary), for starting stock
 * @param {Map}     [args.variantIdsBySku] sku → Shopify variant GID (from Shopify); falls back to the rows
 * @param {string}  [args.productId]      Shopify product GID if the product already exists
 * @param {string}  [args.templateSuffix] product template, e.g. "premium-apparel"
 * @param {string[]} [args.sheetTags]     extra sheet columns as tags ("season: Winter")
 * @param {string}  [args.handle]         web address to use (default: title + style code)
 * @param {string}  [args.newStatus]      Settings "New products start as": ACTIVE or DRAFT
 * @returns {{ input: object, isCreate: boolean, premiumSkuByOptions: Map }}
 *   premiumSkuByOptions: "Colour|Size" (as shown in Shopify) → Premium SKU, so the import can
 *   tell which Shopify variant is which (they all share the style code as SKU).
 */
export function buildProductSetInput({
  style,
  variants,
  pricing = {},
  locationId = null,
  variantIdsBySku = new Map(),
  productId = null,
  templateSuffix = null,
  sheetTags = [],
  handle = null,
  newStatus = "ACTIVE",
}) {
  if (!style?.style) throw new Error("buildProductSetInput needs a style row");
  if (!variants?.length) throw new Error(`Style ${style.style} has no SKUs – fetch it from Premium first`);

  const raw = style.rawJson ? JSON.parse(style.rawJson) : {};
  const details = skuDetailsFromRaw(raw);
  const order = orderFromRaw(raw);
  const rule = pricing.rule || DEFAULT_RULE;
  const percent = pricing.percent ?? DEFAULT_PERCENT;

  // Colour label per SKU. If two Premium colour codes share one name (e.g. two "Black"),
  // add the code so every Colour × Size combination stays unique (Shopify requires that).
  const codesPerName = new Map();
  for (const v of variants) {
    const d = details.get(v.sku);
    const name = d?.colourName || tidyName(v.colour);
    if (!codesPerName.has(name)) codesPerName.set(name, new Set());
    codesPerName.get(name).add(d?.colourCode || "");
  }
  const baseLabel = (v) => {
    const d = details.get(v.sku);
    const name = d?.colourName || tidyName(v.colour);
    return codesPerName.get(name).size > 1 && d?.colourCode ? `${name} (${d.colourCode})` : name;
  };
  const colourLabel = clashFreeColourLabels(variants, baseLabel);

  // Every SKU we know, discontinued ones included (missing ones would be DELETED by Shopify).
  const rows = [...variants].sort(
    (a, b) =>
      sortBy(order.colours)(details.get(a.sku)?.colourName || tidyName(a.colour), details.get(b.sku)?.colourName || tidyName(b.colour)) ||
      sortBy(order.sizes)(a.size, b.size),
  );

  // Sizes as Premium's website shows them (women's "LS" → "S"); Premium's code stays in premium.sku
  const labels = sizeLabels([...order.sizes, ...rows.map((v) => v.size)]);
  const sizeLabel = (v) => labels.get(String(v.size).trim()) ?? tidyName(v.size);

  const seen = new Set();
  const premiumSkuByOptions = new Map();
  for (const v of rows) {
    const key = `${colourLabel(v)}|${sizeLabel(v)}`;
    if (seen.has(key)) throw new Error(`Style ${style.style}: two SKUs have the same colour and size (${key})`);
    seen.add(key);
    premiumSkuByOptions.set(key, v.sku);
  }

  const existingId = productId || style.shopifyProductId || null;
  const isCreate = !existingId;

  const colourValues = unique(rows.map(colourLabel));
  const sizeValues = unique(rows.map(sizeLabel));

  const variantInputs = rows.map((v) => {
    const d = details.get(v.sku);
    const id = variantIdsBySku.get(v.sku) || v.shopifyVariantId || null;
    const variant = {
      ...(id && !isCreate ? { id } : {}),
      optionValues: [
        { optionName: COLOUR, name: colourLabel(v) },
        { optionName: SIZE, name: sizeLabel(v) },
      ],
      sku: style.style, // the style code, like AS Colour ("SKU: 5001" on the product page)
      price: calculatePrice(v.cost, rule, percent),
      inventoryPolicy: "DENY", // don't sell when out of stock
      inventoryItem: { sku: style.style, cost: v.cost, tracked: true },
      ...(d?.barcode ? { barcodes: [barcodeInput(d.barcode)] } : {}),
    };
    if (isCreate) {
      if (locationId) {
        variant.inventoryQuantities = [
          { locationId, name: "available", quantity: v.removed ? 0 : Math.max(0, v.stock || 0) },
        ];
      }
      // No variant.file here: colour photos are NOT product gallery photos (like the live
      // AS Colour products). They are linked per colour through custom.variant_images
      // by premium-theme-fields.server.js after the product exists.
    }
    return variant;
  });

  const input = {
    productOptions: [
      { name: COLOUR, position: 1, values: colourValues.map((name) => ({ name })) },
      { name: SIZE, position: 2, values: sizeValues.map((name) => ({ name })) },
    ],
    variants: variantInputs,
  };

  // Sent on EVERY import, like Trends: title, handle, description, vendor, type, tags
  const title = productTitle(style, raw);
  const category = style.category || raw.category || "";
  Object.assign(input, {
    title,
    handle: handle || productHandle(title, style.style),
    descriptionHtml: raw.html_description || "",
    vendor: VENDOR, // "Premium Apparel", like Trends' "TRENDS"; the real brand stays in our DB
    productType: category,
    tags: productTags({ style: style.style, category, sheetTags }),
  });
  // Status (Farhan, 18 Dec 2026): only for NEW products, or a style coming back (removed by
  // Premium, or re-uploaded after Remove = not IMPORTED yet). After that staff own Active/Draft.
  if (isCreate || style.status !== "IMPORTED")
    input.status = newStatus === "DRAFT" ? "DRAFT" : "ACTIVE";

  // First import only: photos, the premium.style lookup field and the template
  if (isCreate) {
    Object.assign(input, {
      metafields: [{ ...STYLE_METAFIELD, type: STYLE_METAFIELD_TYPE, value: style.style }],
      files: imageFiles(raw, style),
      ...(templateSuffix ? { templateSuffix } : {}),
    });
  }

  return { input, isCreate, premiumSkuByOptions };
}

// Premium titles start with the style code ("101CVC American Apparel CVC …"). Like the live
// AS Colour products ("AS Colour Mens Staple T-Shirts") the product title leaves it out.
export function productTitle(style, raw = {}) {
  const full = String(style.title || raw.title || style.style || "").trim();
  const code = String(style.style || raw.style || "").trim();
  if (!code) return full;
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = full.replace(new RegExp(`^${escaped}\\s*[-–:]?\\s+`, "i"), "").trim();
  return stripped || full;
}

/**
 * Self-repair (10 Dec 2026): a Shopify variant whose hidden premium.sku was never saved (variants
 * 251+ of 5000/1717; R482X/UC25600 colour names with a stray space) is linked to its Premium SKU
 * when its Colour + Size match exactly one Premium SKU that no other variant has. Variants that
 * match nothing (added by hand) are left unlinked, so the import still stops for them.
 * @param {object[]} shopifyVariants   [{ id, sku, hasPremiumSku, selectedOptions }] from Shopify
 *                                     (sku = premium.sku if set, else the variant's own SKU)
 * @param {Map} premiumSkuByOptions    "Colour|Size" → Premium SKU (from buildProductSetInput)
 * @returns {{ variants: object[], repaired: number }}
 */
export function linkVariantsByOptions(shopifyVariants, premiumSkuByOptions) {
  const premiumSkus = new Set(premiumSkuByOptions.values());
  // already linked: premium.sku set, or (products from before F1) the SKU still is Premium's
  const isLinked = (v) => v.hasPremiumSku || premiumSkus.has(v.sku);
  const taken = new Set(shopifyVariants.filter(isLinked).map((v) => v.sku));
  let repaired = 0;
  const variants = shopifyVariants.map((v) => {
    if (isLinked(v)) return v;
    const option = (name) => tidyName(v.selectedOptions?.find((o) => o.name === name)?.value);
    const sku = premiumSkuByOptions.get(`${option(COLOUR)}|${option(SIZE)}`);
    if (!sku || taken.has(sku)) return v;
    taken.add(sku);
    repaired++;
    return { ...v, sku };
  });
  return { variants, repaired };
}

/**
 * Stock to send after an existing product was updated (23 Dec 2026). Uses the levels Shopify has
 * AFTER saving: variants just added (2001CVC: 222 new ones) can already be stocked at 0 there.
 * @param {object[]} variants      PremiumVariant rows
 * @param {Map} shopifyBySku       Premium SKU → Shopify variant with inventoryItem.inventoryLevel
 * @returns {{ toActivate: string[], toSet: object[] }}  not stocked yet / quantities to change
 */
export function planStock(variants, shopifyBySku) {
  const toActivate = [];
  const toSet = [];
  for (const v of variants) {
    const item = shopifyBySku.get(v.sku)?.inventoryItem;
    if (!item?.id) continue;
    const quantity = v.removed ? 0 : Math.max(0, v.stock || 0);
    if (!item.inventoryLevel) toActivate.push(item.id);
    const current = item.inventoryLevel?.quantities?.[0]?.quantity ?? 0;
    if (current !== quantity) toSet.push({ inventoryItemId: item.id, quantity });
  }
  return { toActivate, toSet };
}

// The product gallery gets only Premium's general ("hero") photos, like the live AS Colour
// products. Colour photos are linked per colour via custom.variant_images instead.
// A style without hero photos falls back to the first photo of its first colour.
// Links are cleaned first (premium-photos.js: split names joined, spaces → %20).
export function imageFiles(raw, style) {
  let urls = cleanPhotoUrls(raw.hero);
  if (!urls.length) {
    const first = (raw.colours ?? []).flatMap((c) => cleanPhotoUrls(c.images))[0];
    if (first) urls = [first];
  }
  const alt = productTitle(style, raw);
  return urls.map((originalSource) => ({ originalSource, contentType: "IMAGE", alt }));
}
