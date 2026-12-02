// Run with:  node --test app/lib/premium-activity.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeDetails,
  MAX_DETAIL_ITEMS,
  parseDetails,
  styleDetails,
  syncDetails,
} from "./premium-activity.js";

test("details round-trip, capped at MAX_DETAIL_ITEMS with a 'more' count", () => {
  const items = Array.from({ length: MAX_DETAIL_ITEMS + 7 }, (_, i) => ({
    code: `S${i}`,
    action: "fetched",
    status: "ok",
  }));
  const back = parseDetails(encodeDetails(items));
  assert.equal(back.items.length, MAX_DETAIL_ITEMS);
  assert.equal(back.more, 7);
  assert.deepEqual(parseDetails(encodeDetails([{ code: "A" }])), {
    items: [{ code: "A" }],
    more: 0,
  });
});

test("old runs and bad JSON have no items", () => {
  assert.deepEqual(parseDetails(null), { items: [], more: 0 });
  assert.deepEqual(parseDetails("not json"), { items: [], more: 0 });
  assert.deepEqual(parseDetails('[1, null, {"code":"x"}]').items, [
    { code: "x" },
  ]);
});

test("sync details: stock and price changes with old → new", () => {
  const old = new Map([
    [
      "A-S",
      { style: "101CVC", colour: "Black", size: "S", stock: 5, cost: "7.30" },
    ],
    [
      "A-M",
      { style: "101CVC", colour: "Black", size: "M", stock: 9, cost: "7.30" },
    ],
  ]);
  const items = syncDetails(
    [
      { sku: "A-S", data: { stock: 3 } },
      { sku: "A-M", data: { removed: true, stock: 0, cost: "8.00" } },
    ],
    old,
    (cost) => (Number(cost) * 1.4).toFixed(2),
  );
  assert.deepEqual(items[0], {
    code: "101CVC · A-S",
    title: "Black / S",
    action: "stock",
    status: "ok",
    from: 5,
    to: 3,
  });
  assert.equal(items[1].action, "discontinued");
  assert.equal(items[2].action, "price");
  assert.equal(items[2].from, "$10.22");
  assert.equal(items[2].to, "$11.20");
});

test("style details: fetched, removed by Premium, imported and failed", () => {
  const items = styleDetails({
    fetched: ["101CVC"],
    discontinued: ["ZZGONE"],
    imported: [{ style: "102", title: "Boxy Tee", outcome: "updated" }],
    failed: ["FAKE999", { style: "1301", message: "Shopify said no" }],
  });
  assert.deepEqual(
    items.map((i) => [i.code, i.action, i.status]),
    [
      ["101CVC", "fetched", "ok"],
      ["ZZGONE", "removed_by_premium", "ok"],
      ["102", "updated", "ok"],
      ["FAKE999", "failed", "failed"],
      ["1301", "failed", "failed"],
    ],
  );
  assert.equal(items[4].message, "Shopify said no");
});
