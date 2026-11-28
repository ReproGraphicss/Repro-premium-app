// Run with:  node --test app/lib/admin-format.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { timeAgo, duration, runState, stylePhoto, nzDateTime } from "./admin-format.js";

test("timeAgo and duration read naturally", () => {
  const now = "2026-11-28T12:00:00Z";
  assert.equal(timeAgo(null, now), "never");
  assert.equal(timeAgo("2026-11-28T11:59:40Z", now), "just now");
  assert.equal(timeAgo("2026-11-28T11:45:00Z", now), "15 min ago");
  assert.equal(timeAgo("2026-11-28T09:00:00Z", now), "3 h ago");
  assert.equal(timeAgo("2026-11-20T12:00:00Z", now), "8 days ago");
  assert.equal(duration("2026-11-28T12:00:00Z", "2026-11-28T12:00:45Z"), "45 s");
  assert.equal(duration("2026-11-28T12:00:00Z", "2026-11-28T12:03:12Z"), "3 min 12 s");
  assert.equal(duration("2026-11-28T12:00:00Z", null), "in progress");
});

test("run state: running, needs attention, completed", () => {
  assert.equal(runState({ finishedAt: null }).label, "running");
  assert.equal(runState({ finishedAt: 1, failed: 1 }).label, "needs attention");
  assert.equal(runState({ finishedAt: 1, failed: 1, message: "Sync failed: x" }).label, "needs attention");
  // "0 failed" in the text is a success, not a failure
  assert.equal(runState({ finishedAt: 1, failed: 0, message: "0 created · 4 updated · 0 failed" }).label, "completed");
  assert.equal(runState({ finishedAt: 1, failed: 0, message: "232 SKUs checked" }).label, "completed");
  // unfinished: running for a while, then "stopped" once it is clearly cut off
  const now = "2026-11-28T12:00:00Z";
  assert.equal(runState({ finishedAt: null, startedAt: "2026-11-28T11:50:00Z" }, now).label, "running");
  assert.equal(runState({ finishedAt: null, startedAt: "2026-11-28T10:00:00Z" }, now).label, "stopped (never finished)");
});

test("style photo: hero first, then a colour photo, never throws", () => {
  assert.equal(stylePhoto(JSON.stringify({ hero: ["h.jpg"], colours: [{ images: ["c.jpg"] }] })), "h.jpg");
  assert.equal(stylePhoto({ hero: [], colours: [{ images: [] }, { images: ["c.jpg"] }] }), "c.jpg");
  assert.equal(stylePhoto("not json"), null);
  assert.equal(stylePhoto(null), null);
});

test("NZ date format is fixed (same on server and browser)", () => {
  assert.match(nzDateTime("2026-11-28T00:30:00Z"), /28 Nov/);
  assert.equal(nzDateTime(null), "—");
});
