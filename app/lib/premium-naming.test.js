// Run with:  node --test app/lib/premium-naming.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { sizeLabels, productHandle, productTags, VENDOR } from "./premium-naming.js";

test("women's sizes are shown like Premium's website", () => {
  const m = sizeLabels(["LS", "LM", "LL", "LXL", "L2XL"]);
  assert.deepEqual([...m.values()], ["S", "M", "L", "XL", "2XL"]);
  assert.equal(m.get("LS"), "S");
});

test("unisex sizes stay as they are", () => {
  const m = sizeLabels(["S", "M", "L", "XL", "2XL", "3XL"]);
  assert.deepEqual([...m.values()], ["S", "M", "L", "XL", "2XL", "3XL"]);
});

test("no clash: keep Premium's codes when removing the L would merge two sizes", () => {
  const m = sizeLabels(["S", "M", "L", "LL"]); // "LL" → "L" would clash with "L"
  assert.equal(m.get("LL"), "LL");
  assert.equal(m.get("L"), "L");
});

test("handle = title + style code, like Trends", () => {
  assert.equal(
    productHandle("American Apparel Women's Fine Jersey Boxy T-Shirt", "102"),
    "american-apparel-womens-fine-jersey-boxy-t-shirt-102",
  );
  assert.equal(productHandle("CVC Henley 2004CVC", "2004CVC"), "cvc-henley-2004cvc"); // code not doubled
  assert.equal(productHandle("", "101CVC"), "101cvc");
});

test("tags like Trends: fixed tags + sheet columns, no duplicates", () => {
  assert.deepEqual(productTags({ style: "102", category: "T-Shirt", sheetTags: ["season: Winter", "102"] }), [
    "Premium Apparel",
    "102",
    "T-Shirt",
    "season: Winter",
  ]);
  assert.equal(VENDOR, "Premium Apparel");
});
