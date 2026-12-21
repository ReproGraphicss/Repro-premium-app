// Run with:  node --test app/lib/premium-sync.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { planSync } from "./premium-sync.js";

// Our saved, imported SKUs (shopifyProductId is attached from PremiumStyle by the caller)
const variants = [
  { sku: "A-BL-S", cost: "7.30", stock: 10, removed: false, shopifyProductId: "P1", shopifyVariantId: "V1", inventoryItemId: "I1" },
  { sku: "A-BL-M", cost: "7.30", stock: 0, removed: false, shopifyProductId: "P1", shopifyVariantId: "V2", inventoryItemId: "I2" },
  { sku: "A-WH-S", cost: "7.30", stock: 5, removed: false, shopifyProductId: "P1", shopifyVariantId: "V3", inventoryItemId: "I3" },
  { sku: "NOT-IMPORTED", cost: "5.00", stock: 1, removed: false }, // fetched but never imported
];

test("nothing changed → nothing to do", () => {
  const plan = planSync({ variants, stockItems: [{ sku: "A-BL-S", stock: 10 }], priceItems: [{ sku: "A-BL-S", price: "7.3" }] });
  assert.deepEqual(plan.stock, []);
  assert.deepEqual(plan.prices, []);
  assert.deepEqual(plan.db, []);
  assert.equal(plan.summary.checked, 3);
});

test("stock change is planned for Shopify and the database", () => {
  const plan = planSync({ variants, stockItems: [{ sku: "A-BL-S", stock: 4 }, { sku: "A-BL-M", stock: "12" }] });
  assert.deepEqual(plan.stock, [
    { sku: "A-BL-S", inventoryItemId: "I1", quantity: 4 },
    { sku: "A-BL-M", inventoryItemId: "I2", quantity: 12 },
  ]);
  assert.deepEqual(plan.db, [
    { sku: "A-BL-S", data: { stock: 4 } },
    { sku: "A-BL-M", data: { stock: 12 } },
  ]);
  assert.equal(plan.summary.stockChanged, 2);
});

test("cost change → new price with markup, cost saved", () => {
  const plan = planSync({ variants, priceItems: [{ sku: "A-BL-S", price: "8.000000000001" }], pricing: { rule: "markup", percent: 40 } });
  assert.deepEqual(plan.prices, [
    { sku: "A-BL-S", productId: "P1", variantId: "V1", inventoryItemId: "I1", cost: "8.00", price: "11.20" },
  ]);
  assert.deepEqual(plan.db, [{ sku: "A-BL-S", data: { cost: "8.00" } }]);
});

test("SKUs missing from the reply are unchanged, not removed", () => {
  const plan = planSync({ variants, stockItems: [], priceItems: [] });
  assert.equal(plan.stock.length + plan.prices.length + plan.db.length, 0);
});

test("discontinued SKU → stock 0 and flagged, never deleted, price left alone", () => {
  const plan = planSync({ variants, removed: ["A-WH-S"], priceItems: [{ sku: "A-WH-S", price: "9.99" }] });
  assert.deepEqual(plan.stock, [{ sku: "A-WH-S", inventoryItemId: "I3", quantity: 0 }]);
  assert.deepEqual(plan.db, [{ sku: "A-WH-S", data: { removed: true, stock: 0 } }]);
  assert.deepEqual(plan.prices, []);
  assert.equal(plan.summary.discontinued, 1);
});

test("removed list can hold objects too", () => {
  const plan = planSync({ variants, removed: [{ sku: "A-WH-S" }] });
  assert.equal(plan.stock[0].sku, "A-WH-S");
});

test("a discontinued SKU that comes back is un-flagged", () => {
  const back = variants.map((v) => (v.sku === "A-WH-S" ? { ...v, removed: true, stock: 0 } : v));
  const plan = planSync({ variants: back, stockItems: [{ sku: "A-WH-S", stock: 7 }] });
  assert.deepEqual(plan.db, [{ sku: "A-WH-S", data: { stock: 7, removed: false } }]);
});

test("SKUs that were never imported are ignored", () => {
  const plan = planSync({ variants, stockItems: [{ sku: "NOT-IMPORTED", stock: 99 }], priceItems: [{ sku: "OTHER", price: "1" }] });
  assert.equal(plan.stock.length + plan.prices.length + plan.db.length, 0);
});

test("missing or zero prices from Premium are ignored (never a $0 price)", () => {
  const plan = planSync({ variants, priceItems: [{ sku: "A-BL-S", price: "0" }, { sku: "A-BL-M", price: null }] });
  assert.deepEqual(plan.prices, []);
});

test("resendAll (Full check) re-sends stock and price even when our database matches", () => {
  const plan = planSync({
    variants,
    stockItems: [{ sku: "A-BL-S", stock: 10 }, { sku: "A-BL-M", stock: 0 }],
    priceItems: [{ sku: "A-BL-S", price: "7.3" }],
    removed: ["A-WH-S"],
    resendAll: true,
  });
  assert.deepEqual(plan.stock.map((s) => [s.sku, s.quantity]), [["A-BL-S", 10], ["A-BL-M", 0], ["A-WH-S", 0]]);
  assert.deepEqual(plan.prices.map((p) => [p.sku, p.price]), [["A-BL-S", "10.22"], ["A-BL-M", "10.22"]]);
  assert.equal(plan.summary.stockChanged, 0); // nothing actually changed in Premium
  assert.deepEqual(plan.db, [{ sku: "A-WH-S", data: { removed: true, stock: 0 } }]);
});

test("repriceAll sends every imported price with the new markup (for Settings, later)", () => {
  const plan = planSync({ variants, repriceAll: true, pricing: { rule: "markup", percent: 50 } });
  assert.deepEqual(plan.prices.map((p) => p.price), ["10.95", "10.95", "10.95"]);
  assert.deepEqual(plan.db, []); // costs didn't change
});

test("per-style markup: a style with its own % is priced with it, others use Settings", () => {
  const v = (sku, style) => ({
    sku, style, cost: 10, stock: 5, removed: false,
    shopifyVariantId: `V-${sku}`, inventoryItemId: `I-${sku}`, shopifyProductId: `P-${style}`,
  });
  const plan = planSync({
    variants: [v("A-1", "102"), v("B-1", "1301")],
    pricing: { rule: "markup", percent: 40 },
    percentByStyle: new Map([["102", 60]]),
    repriceAll: true,
  });
  const price = Object.fromEntries(plan.prices.map((p) => [p.sku, p.price]));
  assert.equal(price["A-1"], "16.00"); // 102: own 60%
  assert.equal(price["B-1"], "14.00"); // 1301: Settings 40%
});
