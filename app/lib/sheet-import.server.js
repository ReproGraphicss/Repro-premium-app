// Reads an uploaded Excel or CSV file and returns a list of Premium style codes.
// Adapted from the Trends app's sheet-import.server.js.
import { readSheet } from "read-excel-file/node";
import { parse } from "csv-parse/sync";

const clean = (value) => String(value ?? "").trim();
const toHeader = (value) =>
  clean(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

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

  // 2. Find the column called "style" (or "code" / "sku")
  const headers = rows[0].map(toHeader);
  const column = ["style", "code", "sku"].map((h) => headers.indexOf(h)).find((i) => i >= 0);
  if (column === undefined) throw new Error('The sheet needs a column called "style"');

  // 3. Read every code under it, in capitals, with duplicates removed
  const codes = rows.slice(1).map((row) => clean(row[column]).toUpperCase()).filter(Boolean);
  return [...new Set(codes)];
}