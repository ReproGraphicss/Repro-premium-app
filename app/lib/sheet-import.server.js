// Reads an uploaded Excel or CSV file and returns the Premium style codes in it.
// Adapted from the Trends app's sheet-import.server.js.
import { readSheet } from "read-excel-file/node";
import { parse } from "csv-parse/sync";

// Like Trends (4 Dec 2026): no small row limit, the 5 MB file limit (upload page) is the real cap.
// This is only a safety net against a broken sheet with endless rows.
export const MAX_ROWS = 20000;
// A Premium style code: letters/digits/dashes, starting with a letter or digit, max 20
// characters (e.g. 101CVC, 2004CVC, 5400B). Anything else is skipped, not saved.
const STYLE_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,19}$/;

const clean = (value) => String(value ?? "").trim();
const toHeader = (value) =>
  clean(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

// Returns { codes: [...valid, unique, in capitals], skipped: [...invalid values] }
export async function readStyleSheet(file) {
  const name = file.name || "upload";
  const extension = name.toLowerCase().split(".").pop();

  // 1. Turn the file into rows (an array of arrays)
  let rows;
  if (extension === "xlsx") {
    rows = await readSheet(Buffer.from(await file.arrayBuffer()));
  } else if (extension === "csv" || extension === "txt") {
    rows = parse(await file.text(), { skip_empty_lines: true, relax_column_count: true, bom: true });
  } else {
    throw new Error("Please upload an .xlsx or .csv file");
  }
  if (!rows.length) throw new Error("The sheet is empty");
  if (rows.length - 1 > MAX_ROWS) {
    throw new Error(`The sheet has ${rows.length - 1} rows; the limit is ${MAX_ROWS}. Split it into smaller sheets.`);
  }

  // 2. Find the column called "style" (or "code" / "sku")
  const headers = rows[0].map(toHeader);
  const column = ["style", "code", "sku"].map((h) => headers.indexOf(h)).find((i) => i >= 0);
  if (column === undefined) throw new Error('The sheet needs a column called "style"');

  // 3. Read every code under it, in capitals, duplicates removed, invalid ones skipped
  const values = rows.slice(1).map((row) => clean(row[column]).toUpperCase()).filter(Boolean);
  const codes = [...new Set(values.filter((v) => STYLE_PATTERN.test(v)))];
  const skipped = [...new Set(values.filter((v) => !STYLE_PATTERN.test(v)))];

  // 4. Every OTHER column becomes a tag "column: value", like the Trends app's sheet import
  //    (e.g. a column "season" with "Winter" → tag "season: Winter"). Empty cells are ignored.
  const tagsByCode = {};
  for (const row of rows.slice(1)) {
    const code = clean(row[column]).toUpperCase();
    if (!STYLE_PATTERN.test(code)) continue;
    const tags = (tagsByCode[code] ??= []);
    headers.forEach((header, i) => {
      if (i === column || !header) return;
      const value = clean(row[i]);
      const tag = `${header.replace(/_/g, " ")}: ${value}`.slice(0, 255);
      if (value && !tags.includes(tag)) tags.push(tag);
    });
  }
  return { codes, skipped, tagsByCode };
}
