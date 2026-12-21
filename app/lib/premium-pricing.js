// Turns Premium's cost price into our Shopify sell price (ex GST).
// Plain maths only: no database, no API calls, so it can also be used
// in the browser later (e.g. a price preview on the Settings screen).
//
//   markup 40%  → price = cost × 1.40      ($24.95 → $34.93)
//   margin 40%  → price = cost ÷ (1 − 0.40) ($24.95 → $41.58, 40% of the price is profit)

export const DEFAULT_RULE = "markup";
export const DEFAULT_PERCENT = 40;

// Returns the sell price as a string with 2 decimals, e.g. "34.93"
// (Shopify expects money as a string). Throws on bad input so a product
// can never be priced at $0 or below cost by accident.
export function calculatePrice(cost, rule = DEFAULT_RULE, percent = DEFAULT_PERCENT) {
  const costNumber = Number(cost);
  if (cost === null || cost === undefined || cost === "" || !Number.isFinite(costNumber) || costNumber <= 0) {
    throw new Error(`Invalid cost price: ${cost}`);
  }

  const pct = Number(percent);
  if (!Number.isFinite(pct) || pct < 0) {
    throw new Error(`Invalid pricing percent: ${percent}`);
  }

  // Work in whole cents so rounding is exact (24.95 → 2495).
  const costCents = Math.round(costNumber * 100);

  let priceCents;
  if (rule === "markup") {
    priceCents = Math.round(costCents * (1 + pct / 100));
  } else if (rule === "margin") {
    if (pct >= 100) throw new Error("Margin must be less than 100%");
    priceCents = Math.round(costCents / (1 - pct / 100));
  } else {
    throw new Error(`Unknown pricing rule: ${rule} (use "markup" or "margin")`);
  }

  return (priceCents / 100).toFixed(2);
}

// Per-style markup (18 Dec 2026, like Trends' "individual markup"): a style's own percent wins,
// otherwise the Settings percent. The Settings rule (markup or margin) is used for both.
export function percentFor(stylePercent, settingsPercent) {
  if (stylePercent !== null && stylePercent !== undefined && Number.isFinite(Number(stylePercent)))
    return Number(stylePercent);
  return settingsPercent ?? DEFAULT_PERCENT;
}

// Reads the "own markup" box from the styles page. Empty = use the Settings markup (null).
// Returns { value } or { error } (shown to staff).
export function parseStyleMarkup(raw, rule = DEFAULT_RULE) {
  const text = String(raw ?? "").trim().replace(/%$/, "");
  if (text === "") return { value: null };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 1000)
    return { error: "Markup must be a number from 0% to 1000% (or empty to use Settings)." };
  if (rule === "margin" && value >= 100)
    return { error: "Margin must be less than 100% (or empty to use Settings)." };
  return { value: Math.round(value * 100) / 100 };
}
