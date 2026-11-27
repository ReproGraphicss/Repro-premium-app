// Run with:  node --test app/lib/premium-product.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProductSetInput, PREMIUM_TAG } from "./premium-product.js";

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

test("first import: draft, tagged, metafield, options, exact SKUs, 40% price", () => {
  const { input, isCreate } = buildProductSetInput({ style, variants: rows, locationId: LOCATION });
  assert.equal(isCreate, true);
  assert.equal(input.status, "DRAFT");
  assert.deepEqual(input.tags, [PREMIUM_TAG]);
  assert.deepEqual(input.metafields, [{ namespace: "premium", key: "style", type: "single_line_text_field", value: "TEST1" }]);
  assert.deepEqual(input.productOptions.map((o) => o.name), ["Colour", "Size"]);
  assert.deepEqual(input.productOptions[0].values.map((v) => v.name), ["Black", "White"]); // Premium order
  assert.deepEqual(input.variants.map((v) => v.sku), ["ATEST1BL-S", "ATEST1BL-M", "ATEST1WH-S"]);
  assert.ok(input.variants.every((v) => v.price === "14.00"));
  assert.equal(input.variants[0].inventoryItem.cost, "10.00");
  assert.deepEqual(input.variants[0].inventoryQuantities, [{ locationId: LOCATION, name: "available", quantity: 7 }]);
  assert.equal(input.variants[0].barcodes[0].value, "00191675365133");
  assert.equal(input.variants[2].barcodes, undefined); // no barcode from Premium
  assert.equal(input.variants[0].file.originalSource, "https://img/black.jpg");
  assert.deepEqual(input.files.map((f) => f.originalSource), ["https://img/hero.jpg", "https://img/black.jpg", "https://img/white.jpg"]);
});

test("cost never ends up in a metafield", () => {
  const { input } = buildProductSetInput({ style, variants: rows });
  assert.ok(!JSON.stringify(input.metafields).includes("10.00"));
});

test("second import: keeps variant IDs, never resets staff fields", () => {
  const withIds = rows.map((r, i) => ({ ...r, shopifyVariantId: `gid://shopify/ProductVariant/${i + 1}` }));
  const { input, isCreate } = buildProductSetInput({
    style: { ...style, shopifyProductId: "gid://shopify/Product/99" },
    variants: withIds,
    locationId: LOCATION,
  });
  assert.equal(isCreate, false);
  assert.ok(input.variants.every((v) => v.id?.startsWith("gid://shopify/ProductVariant/")));
  for (const field of ["title", "descriptionHtml", "status", "tags", "metafields", "files", "vendor"]) {
    assert.equal(input[field], undefined, `${field} must not be sent on update`);
  }
  assert.ok(input.variants.every((v) => v.inventoryQuantities === undefined && v.file === undefined));
});

test("discontinued SKUs are still sent, so Shopify does not delete them", () => {
  const withRemoved = [...rows, { sku: "ATEST1RD-S", colour: "Red", size: "S", cost: "10.00", stock: 0, removed: true, shopifyVariantId: "gid://shopify/ProductVariant/9" }];
  const { input } = buildProductSetInput({
    style: { ...style, shopifyProductId: "gid://shopify/Product/99" },
    variants: withRemoved,
  });
  assert.ok(input.variants.some((v) => v.sku === "ATEST1RD-S"));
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

test("barcodes with letters are kept but not labelled GTIN", () => {
  const oddRaw = { ...raw, colours: [{ name: "BL", description: "Black", sizes: [{ size: "S", sku: "Y-S", barcode: "10W8J2LSM0" }] }] };
  const { input } = buildProductSetInput({
    style: { ...style, rawJson: JSON.stringify(oddRaw) },
    variants: [{ sku: "Y-S", colour: "Black", size: "S", cost: "5", stock: 1 }],
  });
  assert.deepEqual(input.variants[0].barcodes, [{ value: "10W8J2LSM0" }]);
});

test("a style with no SKUs is refused", () => {
  assert.throws(() => buildProductSetInput({ style, variants: [] }));
});
