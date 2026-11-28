// Which sales channels new Premium products are published to.
// Decided 28 Nov 2026: the same as the Trends products — Online Store, Point of Sale and
// Shop — automatically, so admins have no extra work. Products still start as DRAFT, so
// nothing shows to customers until staff set them Active.
// Pure function: no API calls, so it can be tested.

export const TRENDS_CHANNELS = [
  { label: "Online Store", handles: ["online_store", "online-store"], names: ["online store"] },
  { label: "Point of Sale", handles: ["pos", "point_of_sale", "point-of-sale"], names: ["point of sale", "pos"] },
  { label: "Shop", handles: ["shop"], names: ["shop"] },
];

/**
 * @param {object[]} publications  [{ id, title, channels: [{ name, handle, appHandle }] }]
 * @returns {{ found: { label: string, publicationId: string }[], missing: string[] }}
 */
export function pickTrendsChannels(publications) {
  const found = [];
  const missing = [];
  for (const wanted of TRENDS_CHANNELS) {
    const hit = (publications ?? []).find((p) => {
      const names = [p?.title, ...(p?.channels ?? []).map((c) => c?.name)].filter(Boolean).map((n) => n.toLowerCase().trim());
      const handles = (p?.channels ?? []).flatMap((c) => [c?.handle, c?.appHandle]).filter(Boolean).map((h) => h.toLowerCase());
      return handles.some((h) => wanted.handles.includes(h)) || names.some((n) => wanted.names.includes(n));
    });
    if (hit?.id) found.push({ label: wanted.label, publicationId: hit.id });
    else missing.push(wanted.label);
  }
  return { found, missing };
}
