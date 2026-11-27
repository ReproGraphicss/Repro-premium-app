// Turns one saved Premium style (PremiumStyle + its PremiumVariant rows) into the
// input for Shopify's `productSet` mutation. Pure function: no database, no API calls.
//
// IMPORTANT – how productSet treats lists (variants, metafields, files, tags):
// Shopify makes the product match the list EXACTLY and deletes anything missing.
// So:
//   • we always send EVERY variant (including discontinued ones) with its existing ID,
//     so a second import updates instead of deleting/duplicating;
//   • on update we never send files, metafields, tags, title, description or status,
//     because staff own those after the first import.
// Cost goes only on the inventory item (admin-only), never in a metafield.
import { calculatePrice, DEFAULT_PERCENT, DEFAULT_RULE } from "./premium-pricing.js";

export const PREMIUM_TAG = "Premium Apparel";
export const STYLE_METAFIELD = { namespace: "premium", key: "style" };
// Shopify can only look products up by a "custom ID" metafield of type `id`
// (automatically unique, so two products can never share a style code).
export const STYLE_METAFIELD_TYPE = "id";
const COLOUR = "Colour";
const SIZE = "Size";

// sku → details that only live in the raw Premium JSON (colour code, barcode, image)
function skuDetailsFromRaw(raw) {
  const details = new Map();
  for (const colour of raw?.colours ?? []) {
    for (const size of colour.sizes ?? []) {
      if (!size?.sku) continue;
      details.set(String(size.sku).trim(), {
        colourCode: colour.name || "",
        colourName: colour.description || colour.name || "",
        barcode: size.barcode ? String(size.barcode).trim() : "",
        image: colour.images?.[0] || null,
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
    const name = colour.description || colour.name;
    if (name && !colours.includes(name)) colours.push(name);
    for (const size of colour.sizes ?? []) {
      if (size?.size && !sizes.includes(String(size.size))) sizes.push(String(size.size));
    }
  }
  return { colours, sizes };
}

// Only label a barcode as GTIN when it really is one (8, 12, 13 or 14 digits).
// Some Premium barcodes contain letters (e.g. "10W8J2LSM0"): keep them, without a type.
function barcodeInput(value) {
  return /^(\d{8}|\d{12,14})$/.test(value) ? { value, type: "GTIN" } : { value };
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
 * @returns {{ input: object, isCreate: boolean }}
 */
export function buildProductSetInput({
  style,
  variants,
  pricing = {},
  locationId = null,
  variantIdsBySku = new Map(),
  productId = null,
  templateSuffix = null,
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
    const name = d?.colourName || v.colour;
    if (!codesPerName.has(name)) codesPerName.set(name, new Set());
    codesPerName.get(name).add(d?.colourCode || "");
  }
  const colourLabel = (v) => {
    const d = details.get(v.sku);
    const name = d?.colourName || v.colour;
    return codesPerName.get(name).size > 1 && d?.colourCode ? `${name} (${d.colourCode})` : name;
  };

  // Every SKU we know, discontinued ones included (missing ones would be DELETED by Shopify).
  const rows = [...variants].sort(
    (a, b) =>
      sortBy(order.colours)(details.get(a.sku)?.colourName || a.colour, details.get(b.sku)?.colourName || b.colour) ||
      sortBy(order.sizes)(a.size, b.size),
  );

  const seen = new Set();
  for (const v of rows) {
    const key = `${colourLabel(v)}|${v.size}`;
    if (seen.has(key)) throw new Error(`Style ${style.style}: two SKUs have the same colour and size (${key})`);
    seen.add(key);
  }

  const existingId = productId || style.shopifyProductId || null;
  const isCreate = !existingId;

  const colourValues = unique(rows.map(colourLabel));
  const sizeValues = unique(rows.map((v) => v.size));

  const variantInputs = rows.map((v) => {
    const d = details.get(v.sku);
    const id = variantIdsBySku.get(v.sku) || v.shopifyVariantId || null;
    const variant = {
      ...(id && !isCreate ? { id } : {}),
      optionValues: [
        { optionName: COLOUR, name: colourLabel(v) },
        { optionName: SIZE, name: v.size },
      ],
      sku: v.sku,
      price: calculatePrice(v.cost, rule, percent),
      inventoryPolicy: "DENY", // don't sell when out of stock
      inventoryItem: { sku: v.sku, cost: v.cost, tracked: true },
      ...(d?.barcode ? { barcodes: [barcodeInput(d.barcode)] } : {}),
    };
    if (isCreate) {
      if (locationId) {
        variant.inventoryQuantities = [
          { locationId, name: "available", quantity: v.removed ? 0 : Math.max(0, v.stock || 0) },
        ];
      }
      if (d?.image) variant.file = { originalSource: d.image, contentType: "IMAGE", alt: colourLabel(v) };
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

  if (isCreate) {
    Object.assign(input, {
      title: style.title || raw.title || style.style,
      descriptionHtml: raw.html_description || "",
      vendor: style.brand || raw.brand || "",
      productType: style.category || raw.category || "",
      status: "DRAFT",
      tags: [PREMIUM_TAG],
      metafields: [{ ...STYLE_METAFIELD, type: STYLE_METAFIELD_TYPE, value: style.style }],
      files: imageFiles(raw, style),
      ...(templateSuffix ? { templateSuffix } : {}),
    });
  }

  return { input, isCreate };
}

// Hero images first, then each colour's images. Each URL only once.
// Variant images (variant.file) must also be in this list, so every colour's first image is included.
function imageFiles(raw, style) {
  const urls = unique([
    ...(raw.hero ?? []),
    ...(raw.colours ?? []).flatMap((c) => c.images ?? []),
  ].filter(Boolean));
  const alt = style.title || style.style;
  return urls.map((originalSource) => ({ originalSource, contentType: "IMAGE", alt }));
}
