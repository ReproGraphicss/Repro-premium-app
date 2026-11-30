// Run with:  node --test app/lib/schema-match.test.js
//
// We keep two copies of the database schema (like the Trends app):
//   prisma/schema.prisma             SQLite, on your computer
//   prisma/production/schema.prisma  MySQL, on Hostinger
// This test fails if they drift apart: same tables, same fields, same types, same
// defaults and unique keys. Only the MySQL column sizes (@db.…) and extra speed-up
// indexes (@@index) may differ.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function readModels(path) {
  const text = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const models = {};
  for (const [, name, body] of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const lines = body
      .split(/\r?\n/) // Windows files end lines with \r\n
      .map((line) => line.replace(/\/\/.*$/, "")) // drop comments
      .map((line) => line.replace(/@db\.\w+(\(\d+\))?/g, "")) // drop MySQL sizes
      .map((line) => line.trim().replace(/\s+/g, " "))
      .filter((line) => line && !line.startsWith("@@index"));
    models[name] = lines.sort();
  }
  return models;
}

test("SQLite and MySQL schemas have the same tables and fields", () => {
  const local = readModels("prisma/schema.prisma");
  const production = readModels("prisma/production/schema.prisma");
  assert.deepEqual(Object.keys(production).sort(), Object.keys(local).sort(), "same tables");
  for (const model of Object.keys(local)) {
    assert.deepEqual(production[model], local[model], `table ${model} differs between the two schema files`);
  }
});

test("long values have big enough MySQL columns", () => {
  const text = readFileSync(new URL("../../prisma/production/schema.prisma", import.meta.url), "utf8");
  assert.match(text, /rawJson\s+String\?\s+@db\.LongText/, "Premium's style data needs LongText");
  assert.match(text, /encryptedToken\s+String\?\s+@db\.Text/);
  assert.match(text, /accessToken\s+String\s+@db\.Text/);
  assert.match(text, /provider = "mysql"/);
});
