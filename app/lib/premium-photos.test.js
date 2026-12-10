import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPhotoUrls, photoStem, photoSearchPrefix } from "./premium-photos.js";
import { imageFiles } from "./premium-product.js";
import { colourPhotos, matchFiles } from "./premium-theme-fields.js";
import { galleryChanged } from "./premium-jobs.js";

const DIR = "https://ik.imagekit.io/premiumapparel/live2/";

// Real links from Premium's feed (4 Dec 2026)
const gbmHero = ["GBM0012", "Men's", "Cotton", "Ankle", "Sock", "10", "Pair", "Pack-Black.png"].map((p) => DIR + p);
const gbmColour = [`${DIR}GBM0012 Men's collon ankle-black-single.png`, `${DIR}GBM0012 Men's Cotton Ankle Sock 10 Pair Pack-Black.png`];
const hero5000B = [`${DIR}5000B_`, `${DIR}26Hero_A1.jpg`, `${DIR}5000B_26Hero_B1.jpg`];
const capImages = [`${DIR}HU15518_HU15518CHM_A1.jpg`, DIR, DIR];

test("normal links are left exactly as they are", () => {
  const urls = [`${DIR}102_102AR_A1.jpg`, `${DIR}102_102AR_A2.jpg?tr=w-800`];
  assert.deepEqual(cleanPhotoUrls(urls), urls);
});

test("a hero link split at its spaces is joined again, spaces written as %20", () => {
  assert.deepEqual(cleanPhotoUrls(gbmHero), [`${DIR}GBM0012%20Men's%20Cotton%20Ankle%20Sock%2010%20Pair%20Pack-Black.png`]);
  assert.deepEqual(cleanPhotoUrls(hero5000B), [`${DIR}5000B_%2026Hero_A1.jpg`, `${DIR}5000B_26Hero_B1.jpg`]);
});

test("spaces in colour links become %20; the apostrophe stays (Premium's server needs it)", () => {
  assert.deepEqual(cleanPhotoUrls(gbmColour), [
    `${DIR}GBM0012%20Men's%20collon%20ankle-black-single.png`,
    `${DIR}GBM0012%20Men's%20Cotton%20Ankle%20Sock%2010%20Pair%20Pack-Black.png`,
  ]);
});

test("bare folder links, empty entries and duplicates are dropped", () => {
  assert.deepEqual(cleanPhotoUrls(capImages), [`${DIR}HU15518_HU15518CHM_A1.jpg`]);
  assert.deepEqual(cleanPhotoUrls(["", null, `${DIR}a.jpg`, `${DIR}a.jpg`]), [`${DIR}a.jpg`]);
  assert.deepEqual(cleanPhotoUrls(undefined), []);
  // a piece left over at the end (no file name follows) is dropped, not sent
  assert.deepEqual(cleanPhotoUrls([`${DIR}a.jpg`, `${DIR}Broken`]), [`${DIR}a.jpg`]);
});

test("product gallery and colour photos use the cleaned links", () => {
  const raw = {
    title: "GBM0012 Gildan Ankle Sock",
    hero: gbmHero,
    colours: [{ name: "BL", description: "Black", images: [...gbmColour, DIR], sizes: [{ sku: "GBM0012BL-OS" }] }],
  };
  assert.deepEqual(
    imageFiles(raw, { style: "GBM0012" }).map((f) => f.originalSource),
    [`${DIR}GBM0012%20Men's%20Cotton%20Ankle%20Sock%2010%20Pair%20Pack-Black.png`],
  );
  assert.equal(colourPhotos(raw)[0].urls.length, 2);
  assert.ok(colourPhotos(raw)[0].urls.every((u) => !u.includes(" ")));
});

test("photo names compare with Shopify's copy even when Shopify changed the spaces", () => {
  assert.equal(photoStem(`${DIR}5000B_%2026Hero_A1.jpg`), "5000b_26hero_a1");
  assert.equal(photoStem("https://cdn.shopify.com/s/files/5000B_26Hero_A1.jpg?v=1"), "5000b_26hero_a1");
  assert.equal(photoStem("https://cdn.shopify.com/s/files/5000B_-26Hero_A1.jpg"), "5000b_26hero_a1");
  assert.equal(photoStem(`${DIR}102_102AR_A1.jpg`), "102_102ar_a1"); // normal names unchanged
  // so the daily refresh does NOT re-upload 5000B's gallery every day
  const premium = cleanPhotoUrls(hero5000B);
  const gallery = ["https://cdn.shopify.com/s/files/5000B_26Hero_A1.jpg?v=1", "https://cdn.shopify.com/s/files/5000B_26Hero_B1_3f2a.jpg"];
  assert.equal(galleryChanged(premium, gallery), false);
  // and an uploaded colour photo is found again by name
  const url = cleanPhotoUrls(gbmColour)[0];
  const files = [{ id: "F1", url: "https://cdn.shopify.com/s/files/GBM0012_Mens_collon_ankle-black-single.png" }];
  assert.equal(matchFiles([url], files).get(url), "F1");
});

test("search prefix: the safe start of a name for Shopify's Files search", () => {
  assert.equal(photoSearchPrefix(`${DIR}101CVC_101CVCBL_A1.jpg`), "101cvc_101cvcbl_a1");
  assert.equal(photoSearchPrefix(`${DIR}5000B_%2026Hero_A1.jpg`), "5000b_");
  assert.equal(photoSearchPrefix(cleanPhotoUrls(gbmColour)[0]), "gbm0012");
});
