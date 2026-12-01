// F2 (1 Dec 2026): extra product-page content made from Premium's data, so staff don't have
// to fill it in. Pure functions (no database, no API calls), so they are tested.
//   • size guide image  — Premium's size_chart table drawn as a clean SVG
//   • turnaround        — from Premium's ships_from_au (like Premium's "Ships from Australia")
//   • companion styles  — other Premium styles from the same category
// Storefront-safe data only (measurements, shipping origin, product links). Never cost.

// The product whose branding Premium products copy: AS Colour 5001 on the live store.
// (Here, not in the .server file, so the Settings page can show it as a placeholder.)
export const DEFAULT_BRANDING_REFERENCE = "ascolour-mens-staple-t-shirts";

const decode = (s) =>
  String(s ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const escapeXml = (s) =>
  String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);

// Premium's size_chart HTML table → { unit, sizes: ["SM", …], rows: [{ label, values: […] }] }
// or null when there is no usable table.
export function parseSizeChart(html) {
  const text = String(html ?? "");
  const rowHtml = [...text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  if (rowHtml.length < 2) return null;
  const cells = (row) => [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) => decode(m[1]));
  const [head, ...body] = rowHtml.map(cells);
  if (head.length < 2) return null;
  const corner = head[0];
  const unit = /\bcm\b/i.test(corner) ? "cm" : /\b(in|inch|inches)\b/i.test(corner) ? "inches" : "";
  const sizes = head.slice(1);
  const rows = body
    .filter((r) => r.length >= 2 && r[0])
    .map((r) => ({ label: r[0], values: sizes.map((_, i) => r[i + 1] ?? "") }));
  return rows.length ? { unit, sizes, rows } : null;
}

// Premium's chart headers (SM, MD, LG, 2X…) → the labels shown on the size buttons (S, M, L, 2XL…)
const CHART_SIZE = {
  XXS: "XXS", XS: "XS", SM: "S", S: "S", MD: "M", MED: "M", M: "M", LG: "L", LRG: "L", L: "L",
  XL: "XL", XLG: "XL", XXL: "2XL", "2X": "2XL", "2XL": "2XL", XXXL: "3XL", "3X": "3XL", "3XL": "3XL",
  "4X": "4XL", "4XL": "4XL", "5X": "5XL", "5XL": "5XL", "6X": "6XL", "6XL": "6XL",
};
export const chartSizeLabel = (size) => CHART_SIZE[String(size).trim().toUpperCase()] ?? String(size).trim();

// The size guide as an SVG image (the theme's Size Guide pop-up shows an image).
// Layout: title + product line, then a table with a dark header row, sizes as columns,
// measurements as rows, alternating row shading and rounded corners.
export function sizeChartSvg({ title, style, chart }) {
  if (!chart?.rows?.length) return null;
  const pad = 40;
  const labelWidth = Math.max(170, Math.min(300, 24 + 9.5 * Math.max(...chart.rows.map((r) => r.label.length))));
  const colWidth = Math.max(84, Math.min(130, Math.floor(760 / chart.sizes.length)));
  const tableWidth = labelWidth + colWidth * chart.sizes.length;
  const width = Math.max(640, tableWidth + pad * 2);
  const headerH = 54;
  const rowH = 52;
  const top = 118;
  const height = top + headerH + rowH * chart.rows.length + pad;
  const x0 = pad;
  const colX = (i) => x0 + labelWidth + colWidth * i + colWidth / 2;
  const unitText = chart.unit === "cm" ? "All measurements in centimetres (cm)" : chart.unit ? `All measurements in ${chart.unit}` : "";

  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="${x0}" y="54" font-size="28" font-weight="700" fill="#1a1a1a">Size Guide</text>`,
    `<text x="${x0}" y="84" font-size="15" fill="#5c5f62">${escapeXml(title)}${style ? ` · ${escapeXml(style)}` : ""}</text>`,
    unitText ? `<text x="${x0}" y="104" font-size="13" fill="#8a8a8a">${escapeXml(unitText)}</text>` : "",
    // table frame with rounded corners
    `<clipPath id="t"><rect x="${x0}" y="${top}" width="${tableWidth}" height="${headerH + rowH * chart.rows.length}" rx="12"/></clipPath>`,
    `<g clip-path="url(#t)">`,
    `<rect x="${x0}" y="${top}" width="${tableWidth}" height="${headerH}" fill="#1f2a26"/>`,
  );
  chart.rows.forEach((_, r) => {
    const y = top + headerH + rowH * r;
    parts.push(`<rect x="${x0}" y="${y}" width="${tableWidth}" height="${rowH}" fill="${r % 2 ? "#ffffff" : "#f5f7f6"}"/>`);
  });
  parts.push(`</g>`);
  parts.push(
    `<rect x="${x0 + 0.5}" y="${top + 0.5}" width="${tableWidth - 1}" height="${headerH + rowH * chart.rows.length - 1}" rx="12" fill="none" stroke="#dfe3e1"/>`,
  );
  // header row: "Size" + the sizes
  parts.push(`<text x="${x0 + 22}" y="${top + 33}" font-size="15" font-weight="700" fill="#ffffff">Size</text>`);
  chart.sizes.forEach((size, i) => {
    parts.push(`<text x="${colX(i)}" y="${top + 33}" font-size="16" font-weight="700" fill="#ffffff" text-anchor="middle">${escapeXml(chartSizeLabel(size))}</text>`);
  });
  // measurement rows
  chart.rows.forEach((row, r) => {
    const y = top + headerH + rowH * r + 32;
    parts.push(`<text x="${x0 + 22}" y="${y}" font-size="15" font-weight="600" fill="#1a1a1a">${escapeXml(row.label)}</text>`);
    row.values.forEach((value, i) => {
      parts.push(`<text x="${colX(i)}" y="${y}" font-size="16" fill="#303030" text-anchor="middle">${escapeXml(value || "–")}</text>`);
    });
  });
  // thin column separator after the label column
  parts.push(
    `<line x1="${x0 + labelWidth}" y1="${top + headerH}" x2="${x0 + labelWidth}" y2="${top + headerH + rowH * chart.rows.length}" stroke="#e3e7e5"/>`,
    `</svg>`,
  );
  return parts.filter(Boolean).join("\n");
}

// Premium's ships_from_au per size → the Specifications "Turnaround" line
export function turnaroundText(raw) {
  const flags = (raw?.colours ?? []).flatMap((c) => (c.sizes ?? []).map((s) => s?.ships_from_au)).filter((f) => typeof f === "boolean");
  if (!flags.length) return null;
  if (flags.every(Boolean)) return "Ships from Australia: allow 3 extra working days";
  if (!flags.some(Boolean)) return "In stock in New Zealand";
  return "Most sizes in stock in New Zealand; some ship from Australia (allow 3 extra working days)";
}

// Up to 4 other Premium styles in the store from the same category (same brand first, then by
// style code), like AS Colour's 4 companion styles.
// candidates: [{ style, category, brand, productId }]
export function pickCompanions(current, candidates, max = 4) {
  const category = String(current?.category ?? "").trim().toLowerCase();
  if (!category) return [];
  const brand = String(current?.brand ?? "").trim().toLowerCase();
  return (candidates ?? [])
    .filter((c) => c.productId && c.style !== current.style && String(c.category ?? "").trim().toLowerCase() === category)
    .sort((a, b) => {
      const sameA = String(a.brand ?? "").trim().toLowerCase() === brand ? 0 : 1;
      const sameB = String(b.brand ?? "").trim().toLowerCase() === brand ? 0 : 1;
      return sameA - sameB || String(a.style).localeCompare(String(b.style), "en", { numeric: true });
    })
    .slice(0, max)
    .map((c) => c.productId);
}
