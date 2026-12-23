// Works out what to put in the theme fields the live "tees-polos" product template reads,
// from a Premium style. Pure functions: no database, no API calls (so they can be tested).
//
// Benchmark (decided 28 Nov 2026): the live AS Colour products, e.g.
// reprographics.co.nz/products/ascolour-mens-staple-t-shirts. Same layout, filled with
// Premium's own data:
//   custom.paper_quality      top line          "180gsm, 100% combed cotton."   → weight, fabric
//   custom.short_description  one paragraph     "Regular fit, Crew neck, …"     → features as prose
//   custom.specifications     Size  "XSM, SML, … · Regular fit, crew neck"      → sizes · fit
//                             Fabric "Mid-weight 180 GSM, … · Neck ribbing, …"   → weight, fabric · features
//   variant custom.variant_images  each colour's photos, on the FIRST size of that colour only
// Everything here is storefront-safe catalogue data. Never cost or markup.

import { sizeLabels } from "./premium-naming.js";
import { turnaroundText } from "./premium-extras.js";
import { cleanPhotoUrls, photoStem } from "./premium-photos.js";

export const SPEC_TYPE = "specifications";
export const FIELD = {
  specifications: { namespace: "custom", key: "specifications", type: "mixed_reference" },
  shortDescription: { namespace: "custom", key: "short_description", type: "rich_text_field" },
  paperQuality: { namespace: "custom", key: "paper_quality", type: "single_line_text_field" },
  variantImages: { namespace: "custom", key: "variant_images", type: "list.file_reference" },
};

// Our own Specifications entries are named premium-<style>, e.g. premium-101cvc.
// Only entries with this prefix are ever updated by the app.
export const SPEC_HANDLE_PREFIX = "premium-";
export function specHandle(style) {
  return SPEC_HANDLE_PREFIX + String(style).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// ---------- reading Premium's text ----------

function htmlToText(html) {
  return String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|li|div|ul)\b[^>]*>/gi, "\n") // Premium sometimes opens a <p> without closing the last
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&sup2;/gi, "²")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

// "Fit:" and "Weight:" lines from Premium's html_description, e.g. "Shaped Fit", "156 g/m²"
export function descriptionFacts(raw) {
  // Some descriptions have several facts on one line ("Weight: 180g/m² Fabric: … Colours: …",
  // e.g. 790S). Only a line that itself starts with a label is split, so "Fabric Weight: 108x58"
  // (the thread count of caps) is not taken for the weight.
  const lines = htmlToText(raw?.html_description)
    .split(/\n/)
    .map((l) => l.trim())
    .flatMap((l) => (/^(fit|weight|fabric)\s*:/i.test(l) ? l.split(/\s+(?=(?:fit|weight|fabric|size range|sizes|colours?)\s*:)/i) : [l]))
    .filter(Boolean);
  const pick = (label) => {
    const line = lines.find((l) => l.toLowerCase().startsWith(label + ":"));
    return line ? line.slice(label.length + 1).trim() : "";
  };
  return { fit: pick("fit"), weight: pick("weight"), fabric: pick("fabric") };
}

// Premium features ("Rib binding\rShaped fit\rTear away label") → ["Rib binding", …]
export function featureList(raw) {
  return String(raw?.features ?? "")
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/^[\s•*-]+/, "").trim())
    .filter(Boolean);
}

// Sizes in Premium's order, each once
export function sizeList(raw) {
  const sizes = [];
  for (const colour of raw?.colours ?? []) {
    for (const s of colour.sizes ?? []) {
      const size = String(s?.size ?? "").trim();
      if (size && !sizes.includes(size)) sizes.push(size);
    }
  }
  return sizes;
}

// ---------- the field values ----------

// Top line, like "180gsm, 100% combed cotton." → "156 g/m², 60% Combed Ring Spun Cotton, …"
export function paperQualityText(raw) {
  const facts = descriptionFacts(raw);
  const weight = facts.weight;
  // Premium's own fabric field first; when it is empty, the "Fabric:" line of the description
  const fabric = String(raw?.fabric ?? "").trim() || facts.fabric.replace(/\b(?:EF|ES|AK)\d{4}R?\s+(?:NEW\s+)?/g, ""); // without Premium's fabric codes
  return [weight, fabric].filter(Boolean).join(", ");
}

// Specifications entry fields (size + paper_stock, which the template labels "Fabric").
// Empty values are left out, so we never blank something staff typed into other fields.
export function specificationFields(raw) {
  const { fit } = descriptionFacts(raw);
  // Sizes as shown on the product (women's "LS" → "S", like Premium's website)
  const codes = sizeList(raw);
  const labels = sizeLabels(codes);
  const sizes = codes.map((code) => labels.get(code) ?? code).join(", ");
  const material = paperQualityText(raw);
  const features = featureList(raw).join(", ");
  const fields = [];
  const size = [sizes, fit].filter(Boolean).join(" · ");
  const fabric = [material, features].filter(Boolean).join(" · ");
  if (size) fields.push({ key: "size", value: size });
  if (fabric) fields.push({ key: "paper_stock", value: fabric });
  // F2: where it ships from (Premium's ships_from_au), shown as "Turnaround" by the template
  const turnaround = turnaroundText(raw);
  if (turnaround) fields.push({ key: "turnaround", value: turnaround });
  return fields;
}

// Short description: one paragraph of features, like the AS Colour products.
// Shopify rich text JSON. Returns null when Premium has no features.
export function featuresRichText(raw) {
  const items = featureList(raw);
  if (!items.length) return null;
  return JSON.stringify({
    type: "root",
    children: [{ type: "paragraph", children: [{ type: "text", value: items.join(", ") }] }],
  });
}

// ---------- colour photos ----------

// "https://ik.imagekit.io/x/101CVC_101CVCBL_A1.jpg?tr=1" → "101cvc_101cvcbl_a1"
// Same rule as the gallery check, so names with spaces still match Shopify's copy.
export function fileStem(url) {
  return photoStem(url);
}

// One entry per colour: the SKU of its FIRST size (Premium's order) and its photo URLs.
// Like live, only that first-size variant carries the colour's photos.
export function colourPhotos(raw) {
  const result = [];
  for (const colour of raw?.colours ?? []) {
    const firstSku = (colour.sizes ?? []).map((s) => String(s?.sku ?? "").trim()).find(Boolean);
    const urls = cleanPhotoUrls(colour.images);
    if (firstSku && urls.length) result.push({ colour: colour.description || colour.name || "", firstSku, urls });
  }
  return result;
}

/**
 * Finds already-uploaded Shopify files for Premium photo URLs, by file name.
 * Shopify keeps the original file name, sometimes adding "_<id>" when the name exists.
 * @param {string[]} urls   Premium photo URLs
 * @param {object[]} files  [{ id, url }] Shopify files (url null while still processing)
 * @returns {Map<string, string>} Premium url → Shopify file id (only the ones found)
 */
export function matchFiles(urls, files) {
  const byStem = (files ?? []).filter((f) => f?.id && f?.url).map((f) => ({ id: f.id, stem: fileStem(f.url) }));
  const found = new Map();
  for (const url of urls ?? []) {
    const stem = fileStem(url);
    if (!stem) continue;
    const hit = byStem.find((f) => f.stem === stem) || byStem.find((f) => f.stem.startsWith(stem + "_"));
    if (hit) found.set(url, hit.id);
  }
  return found;
}
