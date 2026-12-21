// Run with:  node --test app/lib/premium-pricing.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePrice } from "./premium-pricing.js";

test("default is 40% markup", () => {
  assert.equal(calculatePrice("24.95"), "34.93");
});

test("markup works with Premium's long decimals", () => {
  assert.equal(calculatePrice("34.950000000000003", "markup", 40), "48.93");
});

test("margin 40% means 40% of the sell price is profit", () => {
  assert.equal(calculatePrice("24.95", "margin", 40), "41.58");
});

test("0% markup sells at cost", () => {
  assert.equal(calculatePrice("10", "markup", 0), "10.00");
});

test("bad input throws instead of giving a $0 price", () => {
  assert.throws(() => calculatePrice(""));
  assert.throws(() => calculatePrice("abc"));
  assert.throws(() => calculatePrice("0"));
  assert.throws(() => calculatePrice("-5"));
  assert.throws(() => calculatePrice("10", "markup", -1));
  assert.throws(() => calculatePrice("10", "margin", 100));
  assert.throws(() => calculatePrice("10", "discount", 10));
});

test("per-style markup: own percent wins, empty uses Settings", async () => {
  const { percentFor, parseStyleMarkup } = await import("./premium-pricing.js");
  assert.equal(percentFor(null, 40), 40);
  assert.equal(percentFor(undefined, 40), 40);
  assert.equal(percentFor(55, 40), 55);
  assert.equal(percentFor(0, 40), 0); // 0% is a real choice (sell at cost)
  assert.equal(percentFor(null, null), 40); // default
  assert.deepEqual(parseStyleMarkup(""), { value: null });
  assert.deepEqual(parseStyleMarkup(" 55 "), { value: 55 });
  assert.deepEqual(parseStyleMarkup("37.555%"), { value: 37.56 });
  assert.ok(parseStyleMarkup("abc").error);
  assert.ok(parseStyleMarkup("-5").error);
  assert.ok(parseStyleMarkup("1001").error);
  assert.ok(parseStyleMarkup("100", "margin").error);
  assert.deepEqual(parseStyleMarkup("100", "markup"), { value: 100 });
});
