// Which sales channels Premium products are published to.
// Decided 28 Nov 2026: the same as the Trends products — Online Store, Point of Sale and
// Shop — automatically, so admins have no extra work.
// F4 (2 Dec 2026), like Trends: staff tick the channels in Settings; on every import the
// product is published to the ticked channels and unpublished from the unticked ones. Until
// staff save a choice, the default is those three (TRENDS_CHANNELS).
// Pure functions: no API calls, so they can be tested.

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

// A publication's name as staff know it ("Online Store", "Point of Sale", "Shop", …).
// The channel's own name first: Shopify's catalog titles look like
// "Channel Catalog 237483524161 for Online Store".
export function publicationLabel(p) {
  return p?.channels?.find((c) => c?.name)?.name || p?.title || "Sales channel";
}

/**
 * Which channels to publish to and unpublish from (like Trends' applyProductTemplateAndSalesChannels).
 * @param {object[]} publications  the store's publications [{ id, title, channels }]
 * @param {string[]|null} savedIds  the ticked publication IDs from Settings (null = not saved yet)
 * @returns {{ all: {id,label}[], publish: string[], unpublish: string[] }}
 */
export function channelPlan(publications, savedIds) {
  const all = (publications ?? []).filter((p) => p?.id).map((p) => ({ id: p.id, label: publicationLabel(p) }));
  const ids = all.map((p) => p.id);
  const wanted = Array.isArray(savedIds) ? savedIds : pickTrendsChannels(publications).found.map((f) => f.publicationId);
  const publish = ids.filter((id) => wanted.includes(id));
  const unpublish = ids.filter((id) => !wanted.includes(id));
  return { all, publish, unpublish };
}
