// Run with:  node --test app/lib/premium-products.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseStoreStatus,
  searchRank,
  sortBySearch,
  variantDetails,
} from "./premium-products.js";

test("store status: only Active or Draft", () => {
  assert.equal(parseStoreStatus("active"), "ACTIVE");
  assert.equal(parseStoreStatus(" Draft "), "DRAFT");
  assert.equal(parseStoreStatus("ARCHIVED"), null);
  assert.equal(parseStoreStatus(""), null);
  assert.equal(parseStoreStatus(undefined), null);
});

test("variant details: grouped by colour, sizes in order, price at the markup", () => {
  const groups = variantDetails(
    [
      {
        sku: "A-BL-L",
        colour: "Black",
        size: "L",
        cost: "7.30",
        stock: 5,
        shopifyVariantId: "v1",
      },
      { sku: "A-BL-S", colour: "Black", size: "S", cost: "7.30", stock: 2 },
      {
        sku: "A-WH-XL",
        colour: "White",
        size: "XL",
        cost: "7.30",
        stock: 9,
        removed: true,
      },
      { sku: "A-BL-2XL", colour: "Black", size: "2XL", cost: "8.00", stock: 1 },
    ],
    { rule: "markup", percent: 40 },
  );
  assert.deepEqual(
    groups.map((g) => g.colour),
    ["Black", "White"],
  );
  assert.deepEqual(
    groups[0].sizes.map((s) => s.size),
    ["S", "L", "2XL"],
  );
  assert.equal(groups[0].stock, 8);
  assert.equal(groups[0].sizes[1].price, "10.22");
  assert.equal(groups[0].sizes[1].linked, true);
  assert.equal(groups[0].sizes[0].linked, false);
  // a discontinued SKU counts as 0 stock
  assert.equal(groups[1].stock, 0);
  assert.equal(groups[1].sizes[0].removed, true);
});

test("variant details: women's size codes sort like the plain sizes", () => {
  const groups = variantDetails([
    { sku: "x3", colour: "Navy", size: "LXL", cost: "5" },
    { sku: "x1", colour: "Navy", size: "LS", cost: "5" },
    { sku: "x2", colour: "Navy", size: "LM", cost: "5" },
  ]);
  assert.deepEqual(
    groups[0].sizes.map((s) => s.size),
    ["LS", "LM", "LXL"],
  );
});

test("variant details: a bad cost gives no price instead of an error", () => {
  const [g] = variantDetails([
    { sku: "z", colour: "Red", size: "M", cost: "0", stock: 1 },
  ]);
  assert.equal(g.sizes[0].price, null);
});

test("search: exact code, then starts with, then contains, then title only", () => {
  // Order as the database gave it (Recently updated), like the 5000 screenshot.
  const rows = [
    { style: "75000", title: "Gildan Hammer Heavyweight Adult T-Shirt" },
    { style: "65000L", title: "Gildan Softstyle Ladies Midweight T-Shirt" },
    { style: "65000B", title: "Gildan Softstyle Youth Midweight T-Shirt" },
    { style: "65000", title: "Gildan Softstyle Adult Midweight T-Shirt" },
    { style: "5000L", title: "Gildan Heavy Cotton Ladies' T-Shirt" },
    { style: "5000", title: "Gildan Heavy Cotton Adult T-Shirt" },
    { style: "5000B", title: "Gildan Heavy Cotton Youth T-Shirt" },
  ];
  assert.deepEqual(
    sortBySearch(rows, "5000").map((r) => r.style),
    ["5000", "5000L", "5000B", "75000", "65000L", "65000B", "65000"],
  );
  assert.equal(searchRank({ style: "102" }, " 102 "), 0);
  assert.equal(searchRank({ style: "101CVC" }, "101cvc"), 0);
  assert.equal(searchRank({ style: "1301", title: "Tee" }, "tee"), 3);
  // No search: order unchanged.
  assert.deepEqual(sortBySearch(rows, ""), rows);
});
