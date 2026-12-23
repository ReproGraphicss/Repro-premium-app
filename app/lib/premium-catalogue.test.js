// Run with:  node --test app/lib/premium-catalogue.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogueByStyle, cleanFeatures, cleanSupplierText, isSupplierNote } from "./premium-catalogue.js";

const good = {
  style: "2001CVC",
  title: "2001CVC American Apparel Tee",
  colours: [{ sizes: [{ sku: "A-S" }, { sku: "A-M" }] }],
};
const empty = { style: "2001CVC\t", title: null, colours: [{ sizes: [{ sku: "B-S" }] }] };

test("a style listed twice keeps the full copy, in either order (2001CVC)", () => {
  for (const list of [[good, empty], [empty, good]]) {
    const map = catalogueByStyle(list);
    assert.equal(map.size, 1);
    assert.equal(map.get("2001CVC").title, good.title);
    assert.equal(map.get("2001CVC").colours[0].sizes.length, 2);
  }
});

test("entries without a code are skipped, codes are upper case", () => {
  assert.deepEqual([...catalogueByStyle([{ style: " 101cvc " }, { title: "x" }, null]).keys()], ["101CVC"]);
});

test("case packs are removed from features and description, the rest stays", () => {
  assert.equal(cleanFeatures("Soft\rCase Packs: S – 2XL: 72 pieces\rTear away label"), "Soft\rTear away label");
  assert.equal(
    cleanSupplierText("<p>• Soft<br>•&nbsp;Tear away label<br>• Case Packs: S – 2XL: 72 pieces</p>"),
    "<p>• Soft<br>•&nbsp;Tear away label</p>",
  );
});

test("RRP heading, page head and links to Premium's site are removed", () => {
  assert.equal(
    cleanSupplierText(
      '<!DOCTYPE html><html><head><title>TSS416 Product Description</title></head><body><h1>RRP: $249.95</h1><p>Sleek bag</p></body></html>',
    ),
    "<p>Sleek bag</p>",
  );
  assert.equal(cleanSupplierText('<p>See <a href="https://www.premiumcatalogue.co.nz/x">Gildan</a></p>'), "<p>See Gildan</p>");
});

test("clearance and discontinued notes go, the facts on the next lines stay (72800L)", () => {
  assert.equal(
    cleanSupplierText(
      "<p><strong><b>No returns on Clearance Items&nbsp;<br><br>This style</b>&nbsp;has been&nbsp;<b>discontinued</b><br><br>Fit: </strong>Classic Fit</p>",
    ),
    "<p><strong>Fit: </strong>Classic Fit</p>",
  );
});

test("normal text is returned exactly as it was", () => {
  const html = "<p>• Biodegradable bags &amp; recycled cartons<br>• Special fibres</p>\r";
  assert.equal(cleanSupplierText(html), html);
  assert.equal(isSupplierNote("Preshrunk jersey knit"), false);
  assert.equal(cleanSupplierText(null), null);
  assert.equal(cleanFeatures(""), "");
});
