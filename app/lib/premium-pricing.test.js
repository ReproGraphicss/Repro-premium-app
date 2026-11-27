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
