// Tidies Premium's catalogue reply before the app saves it (23 Dec 2026). Pure functions, no
// API or database, so they can be tested.
//
//  1. catalogueByStyle: Premium lists 2001CVC twice, once correctly (37 colours) and once with a
//     hidden tab after the code (no title, 1 colour, no stock). The codes are the same after
//     trimming, so the LAST one used to win and the app saved the empty copy. Now the fuller
//     copy wins, whatever the order.
//  2. cleanSupplierText: Premium's descriptions contain notes meant for resellers (RRP, case
//     packs, clearance and old offer notes, links to Premium's own website). They showed up on the
//     product page or in Google's description text, so they are taken out here. Everything after
//     this (description, short description, Specifications) uses the cleaned text.

const skuCount = (product) =>
  (product.colours ?? []).reduce((n, c) => n + (c.sizes ?? []).filter((s) => s?.sku).length, 0);
const hasTitle = (product) => (String(product.title ?? "").trim() ? 1 : 0);

// true when `a` is the better copy: a title first, then more SKUs
function isFuller(a, b) {
  return hasTitle(a) - hasTitle(b) || skuCount(a) - skuCount(b);
}

/** @returns {Map<string, object>} "101CVC" → Premium's style, cleaned */
export function catalogueByStyle(products) {
  const byStyle = new Map();
  for (const product of products ?? []) {
    const code = String(product?.style ?? "").trim().toUpperCase();
    if (!code) continue;
    const existing = byStyle.get(code);
    if (!existing || isFuller(product, existing) > 0) byStyle.set(code, product);
  }
  for (const [code, product] of byStyle) byStyle.set(code, cleanProduct(product));
  return byStyle;
}

function cleanProduct(product) {
  return {
    ...product,
    html_description: cleanSupplierText(product.html_description),
    features: cleanFeatures(product.features),
  };
}

// ---------- supplier notes ----------

// Checked per line of text, after bullets and spaces at the start are removed
const SUPPLIER_NOTES = [
  /^rrp\b/i,
  /^case packs?\b/i,
  /^carton size\b/i,
  /^no returns?\b/i,
  /\boffer available until\b/i,
  /\bclearance\b/i,
  /\bdiscontinued\b/i,
];

const plainText = (html) =>
  String(html)
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&bull;/gi, "•")
    .trim();

export function isSupplierNote(line) {
  const text = plainText(line).replace(/^[^\p{L}\p{N}$]+/u, "");
  return SUPPLIER_NOTES.some((pattern) => pattern.test(text));
}

// Features are plain text, one per line
export function cleanFeatures(features) {
  if (!features) return features;
  const lines = String(features).split(/\r\n|\r|\n/);
  const kept = lines.filter((line) => !isSupplierNote(line));
  return kept.length === lines.length ? features : kept.join("\r");
}

const LINE_BREAKS = /(<br\s*\/?>|<\/?(?:p|div|ul|ol|li|h[1-6]|table|tbody|tr|td|th|section|article)\b[^>]*>)/i;

export function cleanSupplierText(html) {
  if (!html) return html;
  // A few descriptions are whole web pages: keep only the body's content
  const body = String(html)
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<head\b[\s\S]*?<\/head>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?(?:html|body)\b[^>]*>/gi, "")
    // links go to Premium's own website or forms: keep the words, drop the link
    .replace(/<\/?a\b[^>]*>/gi, "");

  let removed = false;
  const parts = body.split(LINE_BREAKS).map((part) => {
    if (LINE_BREAKS.test(part) || !isSupplierNote(part)) return part;
    removed = true;
    return (part.match(/<[^>]*>/g) ?? []).join(""); // keep <strong> etc. so tags stay in pairs
  });
  if (!removed) return body.trim() === String(html).trim() ? html : body.trim();

  // Taking a note out can leave empty tags and line breaks behind; repeat until nothing changes
  let result = parts.join("");
  for (let before = null; before !== result; ) {
    before = result;
    result = tidyEmptyTags(result);
  }
  return result.trim();
}

function tidyEmptyTags(html) {
  return html
    .replace(/<(strong|b|em|i|span)\b[^>]*>(?:\s|&nbsp;)*<\/\1>/gi, "")
    .replace(/(<(?:p|div|li)\b[^>]*>(?:\s|&nbsp;|<\/?(?:strong|b)>)*)(?:<br\s*\/?>\s*)+/gi, "$1") // breaks left at the start
    .replace(/(?:<br\s*\/?>\s*)+(<\/(?:p|div|li)>)/gi, "$1") // … and at the end
    .replace(/<(p|div|li|h[1-6])\b[^>]*>(?:\s|&nbsp;)*<\/\1>/gi, ""); // nothing left in it
}
