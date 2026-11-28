// Run with:  node --test app/lib/sheet-import.server.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readStyleSheet, MAX_ROWS } from "./sheet-import.server.js";

const csv = (text, name = "styles.csv") => new File([text], name, { type: "text/csv" });

test("reads the style column: capitals, duplicates removed", async () => {
  const result = await readStyleSheet(csv("style,notes\n101cvc,a\n102,b\n101CVC,dup\n 2004cvc ,c\n"));
  assert.deepEqual(result, { codes: ["101CVC", "102", "2004CVC"], skipped: [] });
});

test("also accepts a column called code or sku", async () => {
  assert.deepEqual((await readStyleSheet(csv("Code\n5400B\n"))).codes, ["5400B"]);
  assert.deepEqual((await readStyleSheet(csv("SKU\n307GD\n"))).codes, ["307GD"]);
});

test("invalid values are skipped, never saved", async () => {
  const long = "A".repeat(21);
  const result = await readStyleSheet(csv(`style\n101CVC\n<script>x</script>\n${long}\n-ABC\nHELLO WORLD\n`));
  assert.deepEqual(result.codes, ["101CVC"]);
  assert.deepEqual(result.skipped, ["<SCRIPT>X</SCRIPT>", long, "-ABC", "HELLO WORLD"]);
});

test("too many rows, no style column, empty sheet and wrong file types are refused", async () => {
  const many = "style\n" + Array.from({ length: MAX_ROWS + 1 }, (_, i) => `S${i}`).join("\n");
  await assert.rejects(readStyleSheet(csv(many)), /limit is 1000/);
  await assert.rejects(readStyleSheet(csv("name\nabc\n")), /column called "style"/);
  await assert.rejects(readStyleSheet(csv("")), /empty/);
  await assert.rejects(readStyleSheet(csv("style\n1\n", "styles.pdf")), /\.xlsx or \.csv/);
});
