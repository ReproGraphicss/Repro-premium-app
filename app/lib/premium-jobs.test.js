// Run with:  node --test app/lib/premium-jobs.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickCatalogBatch, galleryChanged } from "./premium-jobs.js";

const now = new Date("2026-12-02T12:00:00Z");
const hoursAgo = (h) => new Date(now.getTime() - h * 3600 * 1000);

test("catalog batch: uploaded first, then ready to import, then products stale for 24 h", () => {
  const styles = [
    { style: "OLD", status: "IMPORTED", importedAt: hoursAgo(30) },
    { style: "FRESH", status: "IMPORTED", importedAt: hoursAgo(2) }, // refreshed recently: skipped
    { style: "NEW2", status: "PENDING", createdAt: hoursAgo(1) },
    { style: "NEW1", status: "PENDING", createdAt: hoursAgo(3) },
    { style: "READY", status: "FETCHED", createdAt: hoursAgo(5) },
    { style: "OLDEST", status: "IMPORTED", importedAt: hoursAgo(50) },
    { style: "GONE", status: "DISCONTINUED", importedAt: hoursAgo(40) }, // re-checked: may come back
    { style: "BAD", status: "FAILED", createdAt: hoursAgo(9) }, // not found earlier: not retried
    { style: "DELETED", status: "REMOVED", importedAt: hoursAgo(90) }, // deleted in Shopify: never
  ];
  assert.deepEqual(pickCatalogBatch(styles, now), ["NEW1", "NEW2", "READY", "OLDEST", "GONE", "OLD"]);
  assert.deepEqual(pickCatalogBatch(styles, now, 2), ["NEW1", "NEW2"]);
});

test("gallery changed: same photos (even with Shopify's suffix) = unchanged", () => {
  const premium = ["https://ik.imagekit.io/p/102_26Hero_A1.jpg", "https://ik.imagekit.io/p/102_26Hero_B1.jpg?tr=1"];
  assert.equal(galleryChanged(premium, ["https://cdn.shopify.com/s/files/102_26Hero_A1.jpg?v=1", "https://cdn.shopify.com/s/files/102_26hero_b1_3f2a.jpg"]), false);
  assert.equal(galleryChanged(premium, ["https://cdn.shopify.com/s/files/102_26Hero_A1.jpg"]), true); // one missing
  assert.equal(galleryChanged(premium, ["https://cdn/a.jpg", "https://cdn/b.jpg"]), true); // different photos
  assert.equal(galleryChanged([], []), false);
});
