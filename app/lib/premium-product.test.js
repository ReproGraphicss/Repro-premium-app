// Run with:  node --test app/lib/premium-product.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProductSetInput, PREMIUM_TAG, linkVariantsByOptions, planStock } from "./premium-product.js";

const raw = {
  style: "TEST1",
  title: "TEST1 Test Tee",
  brand: "Test Brand",
  category: "T-Shirts",
  html_description: "<p>Soft tee</p>",
  hero: ["https://img/hero.jpg"],
  colours: [
    {
      name: "BL",
      description: "Black",
      images: ["https://img/black.jpg"],
      sizes: [
        { size: "S", sku: "ATEST1BL-S", barcode: "00191675365133", price: "10" },
        { size: "M", sku: "ATEST1BL-M", barcode: "00191675365140", price: "10" },
      ],
    },
    {
      name: "WH",
      description: "White",
      images: ["https://img/white.jpg"],
      sizes: [{ size: "S", sku: "ATEST1WH-S", price: "10" }],
    },
  ],
};

const style = { style: "TEST1", title: raw.title, brand: raw.brand, category: raw.category, rawJson: JSON.stringify(raw) };
const rows = [
  { sku: "ATEST1WH-S", colour: "White", size: "S", cost: "10.00", stock: 3, removed: false },
  { sku: "ATEST1BL-M", colour: "Black", size: "M", cost: "10.00", stock: 0, removed: false },
  { sku: "ATEST1BL-S", colour: "Black", size: "S", cost: "10.00", stock: 7, removed: false },
];
const LOCATION = "gid://shopify/Location/1";

test("first import (like Trends): active, vendor, tags, handle, style code as SKU, 40% price", () => {
  const { input, isCreate, premiumSkuByOptions } = buildProductSetInput({ style, variants: rows, locationId: LOCATION });
  assert.equal(isCreate, true);
  assert.equal(input.status, "ACTIVE");
  assert.equal(input.vendor, "Premium Apparel");
  assert.equal(input.handle, "test-tee-test1");
  assert.deepEqual(input.tags, [PREMIUM_TAG, "TEST1", "T-Shirts"]);
  assert.deepEqual(input.metafields, [{ namespace: "premium", key: "style", type: "id", value: "TEST1" }]);
  assert.deepEqual(input.productOptions.map((o) => o.name), ["Colour", "Size"]);
  assert.deepEqual(input.productOptions[0].values.map((v) => v.name), ["Black", "White"]); // Premium order
  // Every variant's SKU = the style code (like AS Colour); Premium's SKU is matched by options
  assert.ok(input.variants.every((v) => v.sku === "TEST1" && v.inventoryItem.sku === "TEST1"));
  assert.equal(premiumSkuByOptions.get("Black|S"), "ATEST1BL-S");
  assert.equal(premiumSkuByOptions.get("White|S"), "ATEST1WH-S");
  assert.ok(input.variants.every((v) => v.metafields === undefined)); // set separately, never via productSet
  assert.ok(input.variants.every((v) => v.price === "14.00"));
  assert.equal(input.variants[0].inventoryItem.cost, "10.00");
  assert.deepEqual(input.variants[0].inventoryQuantities, [{ locationId: LOCATION, name: "available", quantity: 7 }]);
  assert.equal(input.variants[0].barcodes[0].value, "00191675365133");
  assert.equal(input.variants[2].barcodes, undefined); // no barcode from Premium
  // Like live AS Colour: gallery = hero photos only; colour photos are NOT attached to variants here
  assert.ok(input.variants.every((v) => v.file === undefined));
  assert.deepEqual(input.files.map((f) => f.originalSource), ["https://img/hero.jpg"]);
  assert.equal(input.title, "Test Tee"); // style code removed
});

test("cost never ends up in a metafield", () => {
  const { input } = buildProductSetInput({ style, variants: rows });
  assert.ok(!JSON.stringify(input.metafields).includes("10.00"));
});

test("second import (like Trends): keeps variant IDs, re-sends details, never photos/metafields", () => {
  const withIds = rows.map((r, i) => ({ ...r, shopifyVariantId: `gid://shopify/ProductVariant/${i + 1}` }));
  const { input, isCreate } = buildProductSetInput({
    style: { ...style, shopifyProductId: "gid://shopify/Product/99" },
    variants: withIds,
    locationId: LOCATION,
    sheetTags: ["season: Winter"],
  });
  assert.equal(isCreate, false);
  assert.ok(input.variants.every((v) => v.id?.startsWith("gid://shopify/ProductVariant/")));
  // Re-sent on every import, like Trends
  assert.equal(input.title, "Test Tee");
  assert.equal(input.status, "ACTIVE"); // not IMPORTED yet (e.g. re-uploaded) → Settings status
  assert.equal(input.vendor, "Premium Apparel");
  assert.deepEqual(input.tags, [PREMIUM_TAG, "TEST1", "T-Shirts", "season: Winter"]);
  // First import only
  for (const field of ["metafields", "files", "templateSuffix"]) {
    assert.equal(input[field], undefined, `${field} must not be sent on update`);
  }
  assert.ok(input.variants.every((v) => v.inventoryQuantities === undefined && v.file === undefined));
});

test("women's sizes shown like Premium's website, Premium SKU still matched", () => {
  const ladiesRaw = {
    ...raw,
    colours: [{ name: "BL", description: "Black", sizes: [{ size: "LS", sku: "L-BL-LS" }, { size: "L2XL", sku: "L-BL-L2XL" }] }],
  };
  const { input, premiumSkuByOptions } = buildProductSetInput({
    style: { ...style, rawJson: JSON.stringify(ladiesRaw) },
    variants: [
      { sku: "L-BL-LS", colour: "Black", size: "LS", cost: "5", stock: 1 },
      { sku: "L-BL-L2XL", colour: "Black", size: "L2XL", cost: "5", stock: 1 },
    ],
  });
  assert.deepEqual(input.productOptions[1].values.map((v) => v.name), ["S", "2XL"]);
  assert.equal(premiumSkuByOptions.get("Black|2XL"), "L-BL-L2XL");
});

test("discontinued SKUs are still sent, so Shopify does not delete them", () => {
  const withRemoved = [...rows, { sku: "ATEST1RD-S", colour: "Red", size: "S", cost: "10.00", stock: 0, removed: true, shopifyVariantId: "gid://shopify/ProductVariant/9" }];
  const { input, premiumSkuByOptions } = buildProductSetInput({
    style: { ...style, shopifyProductId: "gid://shopify/Product/99" },
    variants: withRemoved,
  });
  assert.equal(input.variants.length, 4);
  assert.ok(input.variants.some((v) => v.id === "gid://shopify/ProductVariant/9"));
  assert.equal(premiumSkuByOptions.get("Red|S"), "ATEST1RD-S");
  assert.ok(input.productOptions[0].values.some((v) => v.name === "Red"));
});

test("two colour codes with the same name get the code added", () => {
  const dupRaw = {
    ...raw,
    colours: [
      { name: "BL", description: "Black", sizes: [{ size: "S", sku: "X-BL-S" }] },
      { name: "BK", description: "Black", sizes: [{ size: "S", sku: "X-BK-S" }] },
    ],
  };
  const { input } = buildProductSetInput({
    style: { ...style, rawJson: JSON.stringify(dupRaw) },
    variants: [
      { sku: "X-BL-S", colour: "Black", size: "S", cost: "5", stock: 1 },
      { sku: "X-BK-S", colour: "Black", size: "S", cost: "5", stock: 1 },
    ],
  });
  assert.deepEqual(input.productOptions[0].values.map((v) => v.name), ["Black (BL)", "Black (BK)"]);
});

test("two SKUs with the same colour and size: the extra one gets its product code, none dropped", () => {
  // Like Premium's 5000 Sand (two 4XL SKUs) and RDTORG (4 towels, all Grey/Blue · Uni)
  const clashRaw = {
    ...raw,
    colours: [{ name: "SA", description: "Sand", sizes: [
      { size: "S", sku: "50002SA-S" }, { size: "M", sku: "50002SA-M" },
      { size: "4XL", sku: "50002SAOS-4XL" }, { size: "4XL", sku: "A50002SAOS-4XL" },
    ] }],
  };
  const rowsIn = clashRaw.colours[0].sizes.map((s) => ({ sku: s.sku, colour: "Sand", size: s.size, cost: "5", stock: 1 }));
  const { input, premiumSkuByOptions } = buildProductSetInput({ style: { ...style, rawJson: JSON.stringify(clashRaw) }, variants: rowsIn });
  assert.equal(input.variants.length, 4);
  assert.deepEqual(input.productOptions[0].values.map((v) => v.name), ["Sand", "Sand (A50002SAOS)"]);
  assert.equal(premiumSkuByOptions.get("Sand|4XL"), "50002SAOS-4XL");
  assert.equal(premiumSkuByOptions.get("Sand (A50002SAOS)|4XL"), "A50002SAOS-4XL");
  assert.equal(premiumSkuByOptions.get("Sand|S"), "50002SA-S");
});

test("barcodes with letters are kept but not labelled GTIN", () => {
  const oddRaw = { ...raw, colours: [{ name: "BL", description: "Black", sizes: [{ size: "S", sku: "Y-S", barcode: "10W8J2LSM0" }] }] };
  const { input } = buildProductSetInput({
    style: { ...style, rawJson: JSON.stringify(oddRaw) },
    variants: [{ sku: "Y-S", colour: "Black", size: "S", cost: "5", stock: 1 }],
  });
  assert.deepEqual(input.variants[0].barcodes, [{ value: "10W8J2LSM0" }]);
});

test("GTIN check digit: real ones pass, Premium's bad ones (711) fail", async () => {
  const { isValidGtin } = await import("./premium-product.js");
  assert.equal(isValidGtin("00191675365133"), true); // GTIN-14
  assert.equal(isValidGtin("4006381333931"), true); // EAN-13
  assert.equal(isValidGtin("036000291452"), true); // UPC-A
  assert.equal(isValidGtin("96385074"), true); // EAN-8
  assert.equal(isValidGtin("00821780033303"), false); // 711: check digit should be 5
  assert.equal(isValidGtin("00884074039959"), false); // 1566
  assert.equal(isValidGtin("10W8J2LSM0"), false);
  assert.equal(isValidGtin("12345"), false);
});

test("a barcode with a wrong check digit is kept but not labelled GTIN", () => {
  const badRaw = { ...raw, colours: [{ name: "BL", description: "Black", sizes: [{ size: "S", sku: "Y-S", barcode: "00821780033303" }] }] };
  const { input } = buildProductSetInput({
    style: { ...style, rawJson: JSON.stringify(badRaw) },
    variants: [{ sku: "Y-S", colour: "Black", size: "S", cost: "5", stock: 1 }],
  });
  assert.deepEqual(input.variants[0].barcodes, [{ value: "00821780033303" }]);
});

test("title: style code removed only at the start; never left empty", async () => {
  const { productTitle } = await import("./premium-product.js");
  assert.equal(productTitle({ style: "101CVC", title: "101CVC American Apparel CVC Womens Racerneck Tank" }), "American Apparel CVC Womens Racerneck Tank");
  assert.equal(productTitle({ style: "1301", title: "1301 American Apparel Heavyweight Tee" }), "American Apparel Heavyweight Tee");
  assert.equal(productTitle({ style: "102", title: "Classic 102 Tee" }), "Classic 102 Tee");
  assert.equal(productTitle({ style: "102", title: "102" }), "102");
});

test("no hero photos: the gallery falls back to the first colour photo", () => {
  const noHero = { ...raw, hero: [] };
  const { input } = buildProductSetInput({ style: { ...style, rawJson: JSON.stringify(noHero) }, variants: rows });
  assert.deepEqual(input.files.map((f) => f.originalSource), ["https://img/black.jpg"]);
});

test("a style with no SKUs is refused", () => {
  assert.throws(() => buildProductSetInput({ style, variants: [] }));
});

// 10 Dec 2026: R482X " Safety Yellow / Black", UC25600 "White / Black Mesh " — Shopify trims
// option names, so we must send them trimmed or the variants can't be matched back.
test("colour names with stray spaces are tidied, so they match what Shopify saves", () => {
  const spaced = JSON.parse(JSON.stringify(raw));
  spaced.colours[0].description = " Safety  Yellow / Black ";
  const spacedStyle = { ...style, rawJson: JSON.stringify(spaced) };
  const { input, premiumSkuByOptions } = buildProductSetInput({ style: spacedStyle, variants: rows, locationId: LOCATION });
  assert.deepEqual(input.productOptions[0].values.map((v) => v.name), ["Safety Yellow / Black", "White"]);
  assert.equal(premiumSkuByOptions.get("Safety Yellow / Black|S"), "ATEST1BL-S");
  // a saved row with spaces (no raw colour) is tidied too
  const noRaw = { ...style, rawJson: null };
  const r = buildProductSetInput({ style: noRaw, variants: [{ ...rows[0], colour: " White " }], locationId: LOCATION });
  assert.equal(r.premiumSkuByOptions.get("White|S"), "ATEST1WH-S");
});

test("self-repair: unlinked variants are linked by Colour + Size; hand-added ones are not", () => {
  const byOptions = new Map([
    ["Black|S", "ATEST1BL-S"],
    ["Black|M", "ATEST1BL-M"],
    ["White|S", "ATEST1WH-S"],
  ]);
  const opts = (c, s) => [{ name: "Colour", value: c }, { name: "Size", value: s }];
  const shopify = [
    { id: "V1", sku: "ATEST1BL-S", hasPremiumSku: true, selectedOptions: opts("Black", "S") }, // fine
    { id: "V2", sku: "TEST1", hasPremiumSku: false, selectedOptions: opts("Black", "M") }, // premium.sku never saved
    { id: "V3", sku: "ATEST1WH-S", hasPremiumSku: false, selectedOptions: opts("White", "S") }, // before F1: SKU is Premium's
    { id: "V4", sku: "TEST1", hasPremiumSku: false, selectedOptions: opts("Red", "S") }, // added by hand
    { id: "V5", sku: "TEST1", hasPremiumSku: false, selectedOptions: opts("Black", "S") }, // same options as V1: not taken twice
  ];
  const { variants, repaired } = linkVariantsByOptions(shopify, byOptions);
  assert.equal(repaired, 1);
  assert.deepEqual(variants.map((v) => v.sku), ["ATEST1BL-S", "ATEST1BL-M", "ATEST1WH-S", "TEST1", "TEST1"]);
  // the import's "variants this app doesn't manage" check still finds V4 and V5
  const ours = new Set(byOptions.values());
  assert.deepEqual(variants.filter((v) => !ours.has(v.sku)).map((v) => v.id), ["V4", "V5"]);
});

test("status (18 Dec 2026): Settings status for new/returning products, never changed after", () => {
  const ids = rows.map((r, i) => ({ ...r, shopifyVariantId: `gid://shopify/ProductVariant/${i + 1}` }));
  const existing = { ...style, shopifyProductId: "gid://shopify/Product/99" };
  // New product: Settings choice
  assert.equal(buildProductSetInput({ style, variants: rows, newStatus: "DRAFT" }).input.status, "DRAFT");
  assert.equal(buildProductSetInput({ style, variants: rows }).input.status, "ACTIVE");
  // Already imported: status not sent, staff's Active/Draft stays
  const kept = buildProductSetInput({ style: { ...existing, status: "IMPORTED" }, variants: ids, newStatus: "DRAFT" });
  assert.equal(kept.input.status, undefined);
  // Coming back (removed by Premium → FETCHED again): Settings status again
  const back = buildProductSetInput({ style: { ...existing, status: "FETCHED" }, variants: ids, newStatus: "DRAFT" });
  assert.equal(back.input.status, "DRAFT");
});

test("stock: new variants Shopify already stocks are only set, not activated again (2001CVC)", () => {
  const item = (id, level) => ({ inventoryItem: { id, inventoryLevel: level === null ? null : { quantities: [{ quantity: level }] } } });
  const shopify = new Map([["NEW", item("i1", 0)], ["SAME", item("i2", 7)], ["NOTSTOCKED", item("i3", null)], ["GONE", item("i4", 5)]]);
  const plan = planStock(
    [{ sku: "NEW", stock: 12 }, { sku: "SAME", stock: 7 }, { sku: "NOTSTOCKED", stock: 3 }, { sku: "GONE", stock: 9, removed: true }, { sku: "UNKNOWN", stock: 1 }],
    shopify,
  );
  assert.deepEqual(plan.toActivate, ["i3"]);
  assert.deepEqual(plan.toSet, [{ inventoryItemId: "i1", quantity: 12 }, { inventoryItemId: "i3", quantity: 3 }, { inventoryItemId: "i4", quantity: 0 }]);
});
