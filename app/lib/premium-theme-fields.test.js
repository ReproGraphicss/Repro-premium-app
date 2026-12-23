// Run with:  node --test app/lib/premium-theme-fields.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  specHandle,
  descriptionFacts,
  featureList,
  sizeList,
  paperQualityText,
  specificationFields,
  featuresRichText,
  colourPhotos,
  matchFiles,
} from "./premium-theme-fields.js";

// Real shape of Premium's 101CVC (shortened)
const raw = {
  style: "101CVC",
  fabric: " 60% Combed Ring Spun Cotton, 40% Recycled Polyester ",
  features: "Rib binding at neckline and armholes\rShaped fit side seamed body\r\rTear away label",
  html_description:
    "<p><strong>Fit: </strong>Shaped Fit</p><p><strong>Fabric:</strong> 60% Combed Ring Spun Cotton, 40% Recycled Polyester<br><strong>Weight:</strong> 156 g/m²<p>• Rib binding</p>",
  colours: [
    {
      name: "BL",
      description: "Black",
      images: ["https://ik.imagekit.io/p/101CVC_101CVCBL_A1.jpg", "https://ik.imagekit.io/p/101CVC_101CVCBL_B1.jpg?tr=w-800"],
      sizes: [{ size: "LS", sku: "A-BL-S" }, { size: "LM", sku: "A-BL-M" }],
    },
    {
      name: "WH",
      description: "White",
      images: ["https://ik.imagekit.io/p/101CVC_101CVCWH_A1.jpg"],
      sizes: [{ size: "LS", sku: "A-WH-S" }, { size: "L2XL", sku: "A-WH-2XL" }],
    },
    { name: "NO", description: "No photos", images: [], sizes: [{ size: "LS", sku: "A-NO-S" }] },
  ],
};

test("spec handle is premium-<style>, safe characters only", () => {
  assert.equal(specHandle("101CVC"), "premium-101cvc");
  assert.equal(specHandle("AB 12/3"), "premium-ab-12-3");
});

test("fit and weight are read from Premium's description (&nbsp; handled)", () => {
  assert.deepEqual(descriptionFacts(raw), { fit: "Shaped Fit", weight: "156 g/m²", fabric: "60% Combed Ring Spun Cotton, 40% Recycled Polyester" });
  assert.deepEqual(descriptionFacts({ html_description: "<p><strong>Fit:&nbsp;</strong>Classic Fit</p>" }), { fit: "Classic Fit", weight: "", fabric: "" });
  assert.deepEqual(descriptionFacts({}), { fit: "", weight: "", fabric: "" });
});

test("features and sizes in Premium's order", () => {
  assert.deepEqual(featureList(raw), ["Rib binding at neckline and armholes", "Shaped fit side seamed body", "Tear away label"]);
  assert.deepEqual(sizeList(raw), ["LS", "LM", "L2XL"]);
});

test("top line (paper_quality) = weight, fabric — like '180gsm, 100% combed cotton.'", () => {
  assert.equal(paperQualityText(raw), "156 g/m², 60% Combed Ring Spun Cotton, 40% Recycled Polyester");
  assert.equal(paperQualityText({ fabric: "100% Cotton" }), "100% Cotton");
  assert.equal(paperQualityText({}), "");
});

test("specifications follow the AS Colour pattern: sizes · fit and material · features", () => {
  assert.deepEqual(specificationFields(raw), [
    { key: "size", value: "S, M, 2XL · Shaped Fit" },
    {
      key: "paper_stock",
      value:
        "156 g/m², 60% Combed Ring Spun Cotton, 40% Recycled Polyester · Rib binding at neckline and armholes, Shaped fit side seamed body, Tear away label",
    },
  ]);
  assert.deepEqual(specificationFields({}), []);
});

test("short description is one paragraph of features", () => {
  const json = JSON.parse(featuresRichText(raw));
  assert.equal(json.children[0].type, "paragraph");
  assert.equal(json.children[0].children[0].value, "Rib binding at neckline and armholes, Shaped fit side seamed body, Tear away label");
  assert.equal(featuresRichText({ features: "  " }), null);
});

test("colour photos go on the first size of each colour; colours without photos are skipped", () => {
  assert.deepEqual(colourPhotos(raw), [
    { colour: "Black", firstSku: "A-BL-S", urls: ["https://ik.imagekit.io/p/101CVC_101CVCBL_A1.jpg", "https://ik.imagekit.io/p/101CVC_101CVCBL_B1.jpg?tr=w-800"] },
    { colour: "White", firstSku: "A-WH-S", urls: ["https://ik.imagekit.io/p/101CVC_101CVCWH_A1.jpg"] },
  ]);
});

test("existing Shopify files are found by file name, including the _<id> suffix", () => {
  const files = [
    { id: "F1", url: "https://cdn.shopify.com/s/files/1/x/files/101CVC_101CVCBL_A1.jpg?v=1" },
    { id: "F2", url: "https://cdn.shopify.com/s/files/1/x/files/101CVC_101CVCBL_B1_3f2a9c1e.jpg?v=1" },
    { id: "F9", url: "https://cdn.shopify.com/s/files/1/x/files/101CVC_101CVCWH_A10.jpg" },
    { id: "F0", url: null },
  ];
  const urls = colourPhotos(raw).flatMap((c) => c.urls);
  const found = matchFiles(urls, files);
  assert.equal(found.get(urls[0]), "F1");
  assert.equal(found.get(urls[1]), "F2");
  assert.equal(found.has(urls[2]), false); // WH_A1 is not WH_A10
});

test("labels on one line are read separately, and fill in a missing fabric (790S)", () => {
  const raw = { fabric: "", html_description: "<p>Weight: 180g/m&sup2; Fabric: 100% Cotton Single Jersey Knit Size Range: XS, S Colours: Red</p>" };
  assert.equal(paperQualityText(raw), "180g/m², 100% Cotton Single Jersey Knit");
});

test("a cap's thread count is not the weight; Premium's fabric codes are left out", () => {
  assert.equal(paperQualityText({ fabric: "Cotton Twill", html_description: "<p>Fabric Weight: 108x58</p>" }), "Cotton Twill");
  assert.equal(paperQualityText({ html_description: "<p>Fabric: EF1005 170gsm Interlock - Main Body</p>" }), "170gsm Interlock - Main Body");
});
