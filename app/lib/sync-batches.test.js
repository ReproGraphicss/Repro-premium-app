import { test } from "node:test";
import assert from "node:assert/strict";
import { runSyncBatches } from "./sync-batches.js";

function fakeServer({ styles, failBatch = -1, stopAt = -1 }) {
  const calls = [];
  let batchNo = 0;
  const post = async (fields) => {
    calls.push(fields);
    if (fields.intent === "syncStart")
      return { ok: true, logId: "L1", styles, batch: 2, label: "Full check" };
    if (fields.intent === "syncBatch") {
      const n = batchNo++;
      if (n === stopAt) return { ok: false, stop: true, message: "token gone" };
      if (n === failBatch) return { ok: false, message: "Shopify said no" };
      return { ok: true, checked: 10, stockSent: 10, pricesSent: 10, stockChanged: 1, pricesChanged: 0 };
    }
    return { ok: true, message: `finished ${fields.totals}` };
  };
  return { post, calls };
}

test("sends the styles in batches and passes the totals to finish", async () => {
  const { post, calls } = fakeServer({ styles: ["A", "B", "C", "D", "E"] });
  const seen = [];
  const out = await runSyncBatches({ mode: "full", post, onProgress: (s) => seen.push(s), shouldStop: () => false });
  const batches = calls.filter((c) => c.intent === "syncBatch").map((c) => c.styles);
  assert.deepEqual(batches, ["A,B", "C,D", "E"]);
  assert.equal(out.ok, true);
  const fin = calls.find((c) => c.intent === "syncFinish");
  assert.equal(fin.stopped, "0");
  assert.deepEqual(JSON.parse(fin.totals), { checked: 30, stockSent: 30, pricesSent: 30, stockChanged: 3, pricesChanged: 0 });
  assert.equal(seen.at(-1).done, 5);
});

test("a failed batch is counted and the run carries on", async () => {
  const { post } = fakeServer({ styles: ["A", "B", "C", "D"], failBatch: 0 });
  const out = await runSyncBatches({ mode: "full", post, onProgress: () => {}, shouldStop: () => false });
  assert.equal(out.ok, false);
});

test("Stop ends after the current batch and says how many are not done", async () => {
  const { post, calls } = fakeServer({ styles: ["A", "B", "C", "D"] });
  let n = 0;
  const out = await runSyncBatches({ mode: "reprice", post, onProgress: () => {}, shouldStop: () => n++ >= 1 });
  assert.equal(calls.filter((c) => c.intent === "syncBatch").length, 1);
  assert.match(out.message, /2 products not done/);
  assert.equal(calls.find((c) => c.intent === "syncFinish").stopped, "1");
});

test("a stop answer from the server ends the run", async () => {
  const { post } = fakeServer({ styles: ["A", "B", "C"], stopAt: 0 });
  const out = await runSyncBatches({ mode: "full", post, onProgress: () => {}, shouldStop: () => false });
  assert.match(out.message, /stopped: token gone/);
});

test("a batch where some products failed counts only those", async () => {
  const post = async (f) => {
    if (f.intent === "syncStart") return { ok: true, logId: "L", styles: ["A", "B"], batch: 2, label: "Full check" };
    if (f.intent === "syncBatch") return { ok: false, failedProducts: 1, checked: 7 };
    return { ok: true, message: "done" };
  };
  const seen = [];
  const out = await runSyncBatches({ mode: "full", post, onProgress: (s) => seen.push(s), shouldStop: () => false });
  assert.equal(out.ok, false);
  assert.equal(seen.at(-1).failedProducts, 1);
  assert.equal(seen.at(-1).checked, 7);
});

test("syncFinish gets the SKU count from the browser (each batch once)", async () => {
  let finish;
  await runSyncBatches({
    mode: "reprice",
    onProgress: () => {},
    shouldStop: () => false,
    post: async (f) => {
      if (f.intent === "syncStart")
        return { ok: true, logId: "1", label: "Markup reprice", batch: 1, styles: ["A", "B"] };
      if (f.intent === "syncBatch") return { ok: true, failedProducts: 0, checked: 10, pricesSent: 9 };
      finish = JSON.parse(f.totals);
      return { ok: true, message: "done" };
    },
  });
  assert.equal(finish.checked, 20);
  assert.equal(finish.pricesSent, 18);
});
