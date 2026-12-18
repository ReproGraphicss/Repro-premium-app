// Run with:  node --test app/lib/premium-audit.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPremiumAudit } from "./premium-audit.js";

const P = (n) => `gid://shopify/Product/${n}`;
const row = (style, extra = {}) => ({
  id: style,
  style,
  title: `${style} Tee`,
  status: "IMPORTED",
  lastError: null,
  shopifyProductId: P(style),
  ...extra,
});
const product = (style, variantsCount, extra = {}) => ({
  id: P(style),
  title: `${style} Tee`,
  status: "ACTIVE",
  style,
  variantsCount,
  ...extra,
});

test("audit: healthy styles are counted, not listed", () => {
  const audit = buildPremiumAudit({
    rows: [row("102"), row("1301")],
    variants: new Map([["102", { total: 65, linked: 65 }], ["1301", { total: 112, linked: 112 }]]),
    products: [product("102", 65), product("1301", 112)],
  });
  assert.equal(audit.checked, 2);
  assert.equal(audit.healthy, 2);
  assert.deepEqual(audit.issues, []);
  assert.match(audit.message, /All 2 styles/);
});

test("audit: the 2001CVC case, variant counts, unlinked SKUs, missing products", () => {
  const audit = buildPremiumAudit({
    rows: [
      row("2001CVC", { title: null }),
      row("AT", { title: null }),
      row("5000"),
      row("R482X"),
      row("GONE"),
      row("NOLINK", { shopifyProductId: null }),
      row("WRONG", { shopifyProductId: P("old") }),
    ],
    variants: new Map([
      ["2001CVC", { total: 6, linked: 6 }],
      ["AT", { total: 6, linked: 6 }],
      ["5000", { total: 317, linked: 250 }],
      ["R482X", { total: 36, linked: 27 }],
      ["GONE", { total: 4, linked: 4 }],
      ["NOLINK", { total: 4, linked: 0 }],
      ["WRONG", { total: 4, linked: 4 }],
    ]),
    products: [product("2001CVC", 6), product("AT", 6), product("5000", 317), product("R482X", 36), product("NOLINK", 4), product("WRONG", 4)],
    missingIds: [P("GONE"), P("old")],
    unfetched: ["2001CVC"],
  });
  const reasons = Object.fromEntries(audit.issues.map((i) => [i.style, i.reasons.join(" | ")]));
  assert.match(reasons["2001CVC"], /Premium details not saved/);
  // Premium has no name for AT, but its data is saved: not a problem
  assert.equal(reasons.AT, undefined);
  assert.match(reasons["5000"], /67 of 317 SKUs not linked/);
  assert.match(reasons.R482X, /9 of 36 SKUs not linked/);
  assert.match(reasons.GONE, /not found/);
  assert.match(reasons.NOLINK, /Not linked/);
  assert.match(reasons.WRONG, /different Shopify product/);
  assert.ok(audit.issues.every((i) => i.action === "repair"));
  assert.equal(audit.repairable, 6);
});

test("audit: variant count differs", () => {
  const audit = buildPremiumAudit({
    rows: [row("1717")],
    variants: new Map([["1717", { total: 358, linked: 358 }]]),
    products: [product("1717", 250)],
  });
  assert.match(audit.issues[0].reasons[0], /Shopify has 250 variants, Premium has 358/);
});

test("audit: manual review for unmanaged variants, duplicates, unknown products and fetch failures", () => {
  const audit = buildPremiumAudit({
    rows: [
      row("R482X", { lastError: "Shopify has 9 variant(s) this app doesn't manage (A, B)." }),
      row("DUP"),
      row("FAKE999", { status: "FAILED", title: null, shopifyProductId: null, lastError: "Not found in Premium's catalogue" }),
      row("ACCTIEWOV", { status: "FETCHED", shopifyProductId: null, lastError: "Price is $0 for 1 SKU" }),
      row("NEW", { status: "PENDING", title: null, shopifyProductId: null }),
    ],
    variants: new Map([
      ["R482X", { total: 36, linked: 36 }],
      ["DUP", { total: 4, linked: 4 }],
      ["ACCTIEWOV", { total: 3, linked: 0 }],
    ]),
    products: [
      product("R482X", 36),
      product("DUP", 4),
      product("DUP", 4, { id: P("dup2") }),
      product("ZZZ", 2, { id: P("stray") }),
      product(null, 1, { id: P("handmade"), title: "Hand made" }),
    ],
  });
  const by = Object.fromEntries(audit.issues.map((i) => [i.key, i]));
  assert.equal(by["style:R482X"].action, "manual");
  assert.equal(by["style:DUP"].action, "manual");
  assert.match(by["style:DUP"].reasons[0], /2 Shopify products/);
  assert.equal(by["style:FAKE999"].action, "manual");
  assert.equal(by["style:ACCTIEWOV"].action, "repair");
  assert.equal(by["style:NEW"], undefined); // uploaded, not fetched yet = normal
  assert.match(by[`product:${P("stray")}`].reasons[0], /ZZZ is not in the app's list/);
  assert.match(by[`product:${P("handmade")}`].reasons[0], /without a style code/);
  assert.equal(audit.checked, 4);
});
