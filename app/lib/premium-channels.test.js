// Run with:  node --test app/lib/premium-channels.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickTrendsChannels } from "./premium-channels.js";

test("finds Online Store, Point of Sale and Shop by app handle", () => {
  const pubs = [
    { id: "P1", title: null, channels: [{ name: "Online Store", handle: "online_store", appHandle: "online_store" }] },
    { id: "P2", title: null, channels: [{ name: "Point of Sale", handle: "pos", appHandle: "pos" }] },
    { id: "P3", title: null, channels: [{ name: "Shop", handle: "shop", appHandle: "shop" }] },
    { id: "P4", title: "Wholesale catalog", channels: [] },
  ];
  assert.deepEqual(pickTrendsChannels(pubs), {
    found: [
      { label: "Online Store", publicationId: "P1" },
      { label: "Point of Sale", publicationId: "P2" },
      { label: "Shop", publicationId: "P3" },
    ],
    missing: [],
  });
});

test("falls back to the name when handles differ", () => {
  const pubs = [{ id: "P9", title: "Online Store", channels: [] }];
  assert.deepEqual(pickTrendsChannels(pubs).found, [{ label: "Online Store", publicationId: "P9" }]);
});

test("real dev-store data: Shop's handle is 'shop-72', found by its name", () => {
  const pubs = [
    { id: "O", title: "Channel Catalog 237483524161 for Online Store", channels: [{ name: "Online Store", handle: "online_store", appHandle: "online_store" }] },
    { id: "S", title: "Channel Catalog 237483589697 for Shop", channels: [{ name: "Shop", handle: "shop-72", appHandle: "shop-72" }] },
    { id: "P", title: "Channel Catalog 237483655233 for Point of Sale", channels: [{ name: "Point of Sale", handle: "pos", appHandle: "pos" }] },
  ];
  assert.deepEqual(pickTrendsChannels(pubs), {
    found: [
      { label: "Online Store", publicationId: "O" },
      { label: "Point of Sale", publicationId: "P" },
      { label: "Shop", publicationId: "S" },
    ],
    missing: [],
  });
});

test("a channel that isn't installed is reported as missing, not an error", () => {
  const pubs = [{ id: "P1", channels: [{ name: "Online Store", handle: "online_store" }] }];
  assert.deepEqual(pickTrendsChannels(pubs).missing, ["Point of Sale", "Shop"]);
  assert.deepEqual(pickTrendsChannels([]).missing, ["Online Store", "Point of Sale", "Shop"]);
});

test("other channels (e.g. Facebook, a B2B catalog) are never picked", () => {
  const pubs = [
    { id: "F", channels: [{ name: "Facebook & Instagram", handle: "facebook" }] },
    { id: "B", title: "B2B Shop catalogue", channels: [] },
  ];
  assert.deepEqual(pickTrendsChannels(pubs).found, []);
});

test("channel plan: default = the Trends three; saved choice wins; others are unpublished", async () => {
  const { channelPlan } = await import("./premium-channels.js");
  const pubs = [
    { id: "p1", title: "Channel Catalog 237483524161 for Online Store", channels: [{ name: "Online Store", handle: "online_store" }] },
    { id: "p2", title: null, channels: [{ name: "Point of Sale", handle: "pos" }] },
    { id: "p3", title: "Shop", channels: [{ name: "Shop", handle: "shop-72" }] },
    { id: "p4", title: "Google & YouTube", channels: [{ name: "Google & YouTube", handle: "google" }] },
  ];
  const def = channelPlan(pubs, null);
  assert.deepEqual(def.publish, ["p1", "p2", "p3"]);
  assert.deepEqual(def.unpublish, ["p4"]);
  assert.deepEqual(def.all.map((a) => a.label), ["Online Store", "Point of Sale", "Shop", "Google & YouTube"]);
  const saved = channelPlan(pubs, ["p1", "p4", "gone"]); // a deleted channel id is ignored
  assert.deepEqual(saved.publish, ["p1", "p4"]);
  assert.deepEqual(saved.unpublish, ["p2", "p3"]);
});
