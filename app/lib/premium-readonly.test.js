// Safety lock (3 Dec 2026): Premium confirmed our API token CAN place real orders.
// The only thing stopping that is our code: every Premium call goes through premiumGet(),
// which only sends GET. These tests read the source files and fail if that ever changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const CLIENT = "app/lib/premium.server.js";

// Every .js/.jsx/.mjs file in app/, scripts/ and server.mjs (tests excluded).
function sourceFiles() {
  const files = [join(ROOT, "server.mjs")];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|jsx|mjs)$/.test(name) && !/\.test\./.test(name)) files.push(full);
    }
  };
  walk(join(ROOT, "app"));
  walk(join(ROOT, "scripts"));
  return files.map((f) => ({
    path: relative(ROOT, f).replaceAll("\\", "/"),
    text: readFileSync(f, "utf8"),
  }));
}

// Code without // and /* */ comments, so warnings like "never POST /v1/orders" don't count.
const withoutComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("only the Premium client and the GET-only check script talk to Premium", () => {
  const callers = sourceFiles()
    .filter((f) => withoutComments(f.text).includes("api.premiumapparel.co.nz"))
    .map((f) => f.path)
    .sort();
  assert.deepEqual(callers, [CLIENT, "scripts/premium-check.mjs"]);
});

test("no code mentions Premium's orders endpoint", () => {
  const hits = sourceFiles()
    .filter((f) => /\/v1\/orders/.test(withoutComments(f.text)))
    .map((f) => f.path);
  assert.deepEqual(hits, []);
});

test("premiumGet refuses anything but GET and only ever sends GET", () => {
  const code = withoutComments(readFileSync(join(ROOT, CLIENT), "utf8"));
  assert.match(code, /if \(method !== "GET"\)\s*\{\s*throw new Error/);
  const fetchCalls = code.match(/fetch\([^)]*\{[\s\S]*?\}\)/g) ?? [];
  assert.equal(fetchCalls.length, 1, "exactly one fetch() in the Premium client");
  assert.match(fetchCalls[0], /method:\s*"GET"/);
});

test("no caller asks premiumGet for another method", () => {
  const bad = sourceFiles()
    .flatMap((f) =>
      (withoutComments(f.text).match(/premiumGet\([^)]*\)/g) ?? [])
        .filter((call) => /method\s*:/.test(call))
        .map((call) => `${f.path}: ${call}`),
    );
  assert.deepEqual(bad, []);
});

test("the check script sends no token and no method (plain GET)", () => {
  const code = withoutComments(
    readFileSync(join(ROOT, "scripts/premium-check.mjs"), "utf8"),
  );
  assert.doesNotMatch(code, /method\s*:/);
  assert.doesNotMatch(code, /Authorization/);
});
