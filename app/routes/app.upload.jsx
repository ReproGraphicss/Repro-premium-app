import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSubmit,
} from "react-router";
import { useResultNotice } from "../lib/use-result-notice";
import { runSyncBatches } from "../lib/sync-batches.js";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { readStyleSheet } from "../lib/sheet-import.server";
import { fetchStylesFromPremium } from "../lib/premium.server";
import {
  importStylesToShopify,
  setProductsDraft,
} from "../lib/premium-import.server";
import { repriceStyle, runPremiumSync } from "../lib/premium-sync.server";
import { saveLogDetails } from "../lib/premium-activity.server";
import { styleDetails } from "../lib/premium-activity";
import {
  calculatePrice,
  parseStyleMarkup,
  percentFor,
} from "../lib/premium-pricing";
import { productTitle } from "../lib/premium-product";
import { nzDateTime, STATUS_BADGE, stylePhoto } from "../lib/admin-format";
import {
  parseStoreStatus,
  sortBySearch,
  variantDetails,
} from "../lib/premium-products";
import {
  publishStylesToOnlineStore,
  readProductStatuses,
  removeStylesFromList,
  deleteStylesFromShopify,
  setStylesStatus,
} from "../lib/premium-products.server";

// Premium styles: the working page (like the Trends app's "Trends Products").
//   number cards · Product management card (all actions) · filters · table (25 per page)

// Fetch refreshes these (IMPORTED stay IMPORTED; click Import to push changes). REMOVED skipped.
const FETCHABLE = ["PENDING", "FAILED", "FETCHED", "IMPORTED", "DISCONTINUED"];
// Import sends these (IMPORTED = update the existing product).
const IMPORTABLE = ["FETCHED", "IMPORTED"];
const PAGE_SIZE = 25;
const STATUS_FILTERS = [
  ["ALL", "All statuses"],
  ["ATTENTION", "Needs attention"],
  ["PENDING", "Uploaded (not fetched)"],
  ["FETCHED", "Ready to import"],
  ["IMPORTED", "In Shopify"],
  ["FAILED", "Failed"],
  ["REMOVED", "Deleted in Shopify"],
  ["DISCONTINUED", "Removed by Premium"],
];
const SORTS = {
  updated: ["Recently updated", { updatedAt: "desc" }],
  style: ["Style code A–Z", { style: "asc" }],
  added: ["Recently added", { createdAt: "desc" }],
};
const STYLE_CODE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;

// ---------- LOADER = GET handler (filters come from the page address, like req.query) ----------
export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 50);
  const status = STATUS_FILTERS.some(
    ([k]) => k === url.searchParams.get("status"),
  )
    ? url.searchParams.get("status")
    : "ALL";
  const sort = SORTS[url.searchParams.get("sort")]
    ? url.searchParams.get("sort")
    : "updated";
  const requestedPage = Math.max(
    1,
    Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1,
  );

  const where = { shop };
  if (status === "ATTENTION")
    where.OR = [
      { status: { in: ["FAILED", "REMOVED"] } },
      { lastError: { not: null } },
    ];
  else if (status !== "ALL") where.status = status;
  if (q)
    where.AND = [
      {
        OR: [
          { style: { contains: q.toUpperCase() } },
          { title: { contains: q } },
        ],
      },
    ];

  const total = await prisma.premiumStyle.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  let styles;
  if (q) {
    // Searching: rank ALL matches by relevance (exact code first), then page.
    // Only id + style are read for the ranking, so this stays light.
    const matches = await prisma.premiumStyle.findMany({
      where,
      orderBy: SORTS[sort][1],
      select: { id: true, style: true },
    });
    const pageIds = sortBySearch(matches, q)
      .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
      .map((m) => m.id);
    const rows = await prisma.premiumStyle.findMany({
      where: { id: { in: pageIds } },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    styles = pageIds.map((id) => byId.get(id)).filter(Boolean);
  } else {
    styles = await prisma.premiumStyle.findMany({
      where,
      orderBy: SORTS[sort][1],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
  }

  // Per-row details from the saved SKUs (only for the 25 rows on this page)
  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  const variants = await prisma.premiumVariant.findMany({
    where: { shop, style: { in: styles.map((s) => s.style) } },
    select: {
      style: true,
      sku: true,
      colour: true,
      size: true,
      cost: true,
      stock: true,
      removed: true,
      shopifyVariantId: true,
    },
  });
  const byStyle = new Map();
  for (const v of variants) {
    if (!byStyle.has(v.style)) byStyle.set(v.style, []);
    byStyle.get(v.style).push(v);
  }
  // Per-style markup (like Trends): the style's own % wins, otherwise Settings
  const priceOf = (cost, stylePercent) => {
    try {
      return Number(
        calculatePrice(
          cost,
          settings?.pricingRule,
          percentFor(stylePercent, settings?.pricingPercent ?? undefined),
        ),
      );
    } catch {
      return null;
    }
  };
  // F5, like Trends' "Store status" column: each product's status in Shopify (read-only)
  let storeStatus = new Map();
  let storeStatusError = null;
  try {
    storeStatus = await readProductStatuses(
      admin,
      styles.map((s) => s.shopifyProductId),
    );
  } catch (error) {
    storeStatusError = error.message;
  }
  const pricing = {
    rule: settings?.pricingRule ?? "markup",
    percent: settings?.pricingPercent ?? undefined,
  };
  const rows = styles.map((s) => {
    const list = byStyle.get(s.style) ?? [];
    const prices = list
      .filter((v) => !v.removed)
      .map((v) => priceOf(v.cost, s.markupPercent))
      .filter((p) => p != null);
    return {
      style: s.style,
      // Premium has styles without a name (AT, PANTS…): show the code, like the Shopify title
      title: s.title
        ? productTitle({ style: s.style, title: s.title })
        : s.rawJson
          ? s.style
          : null,
      status: s.status,
      problem: s.lastError,
      photo: stylePhoto(s.rawJson), // rawJson itself never goes to the browser
      variants: list.length,
      discontinued: list.filter((v) => v.removed).length,
      stock: list.reduce((n, v) => n + (v.removed ? 0 : v.stock), 0),
      priceFrom: prices.length ? Math.min(...prices) : null,
      priceTo: prices.length ? Math.max(...prices) : null,
      updatedAt: s.updatedAt,
      shopifyProductId: s.shopifyProductId,
      // null = not in Shopify; "MISSING" = linked but the product no longer exists
      storeStatus: s.shopifyProductId
        ? storeStatusError
          ? null
          : (storeStatus.get(s.shopifyProductId) ?? "MISSING")
        : null,
      // Details pop-up (admin only; cost never goes to the storefront)
      details: variantDetails(list, {
        ...pricing,
        percent: percentFor(s.markupPercent, pricing.percent),
      }),
      markupPercent: s.markupPercent ?? null, // null = uses the Settings markup
    };
  });

  const groups = await prisma.premiumStyle.groupBy({
    by: ["status"],
    where: { shop },
    _count: { _all: true },
  });
  const counts = Object.fromEntries(
    groups.map((g) => [g.status, g._count._all]),
  );
  const attention = await prisma.premiumStyle.count({
    where: {
      shop,
      OR: [
        { status: { in: ["FAILED", "REMOVED"] } },
        { lastError: { not: null } },
      ],
    },
  });
  const lastSync = await prisma.premiumSyncLog.findFirst({
    where: { shop, job: "sync" },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true, message: true },
  });

  return {
    rows,
    filters: { q, status, sort },
    paging: { page, pages, total },
    counts,
    attention,
    allCount: groups.reduce((n, g) => n + g._count._all, 0),
    lastSync,
    markup: settings?.pricingPercent ?? null,
    pricingRule: settings?.pricingRule ?? "markup",
    storeStatusError,
  };
};

// ---------- ACTION = POST handler ----------
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = form.get("intent");

  // Ticked rows: only real style codes, never more than 100 at once
  const selected = [
    ...new Set(form.getAll("styles").map((s) => String(s).toUpperCase())),
  ]
    .filter((s) => STYLE_CODE.test(s))
    .slice(0, 100);

  if (intent === "fetch") return fetchAction(admin, shop);
  if (intent === "import") return importAction(admin, shop);
  if (intent === "fetchSelected" || intent === "importSelected") {
    if (!selected.length)
      return {
        ok: false,
        message: "Tick at least one style in the table first.",
      };
    return intent === "fetchSelected"
      ? fetchAction(admin, shop, selected)
      : importAction(admin, shop, selected);
  }
  // F5, like Trends Products: store status, publish to Online Store, remove from the list
  if (intent === "deleteShopifyAndList" || intent === "deleteShopifyOnly") {
    if (!selected.length) return { ok: false, message: "Tick at least one style first." };
    return deleteStylesFromShopify(admin, shop, selected, {
      keepInList: intent === "deleteShopifyOnly",
    });
  }
  if (["storeStatus", "publishOnline", "remove"].includes(intent)) {
    if (!selected.length)
      return { ok: false, message: "Tick at least one style first." };
    if (intent === "storeStatus") {
      const status = parseStoreStatus(form.get("status"));
      if (!status) return { ok: false, message: "Choose Active or Draft." };
      return setStylesStatus(admin, shop, selected, status);
    }
    if (intent === "publishOnline")
      return publishStylesToOnlineStore(admin, shop, selected);
    return removeStylesFromList(admin, shop, selected);
  }
  // Per-style markup (18 Dec 2026, like Trends' "Product settings"): save, then re-send that
  // product's prices to Shopify straight away. Empty box = back to the Settings markup.
  if (intent === "styleMarkup") {
    const style = String(form.get("style") || "").toUpperCase();
    if (!STYLE_CODE.test(style)) return { ok: false, message: "Not a style code." };
    const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
    const parsed = parseStyleMarkup(form.get("markup"), settings?.pricingRule);
    if (parsed.error) return { ok: false, message: parsed.error };
    const saved = await prisma.premiumStyle.updateMany({
      where: { shop, style },
      data: { markupPercent: parsed.value },
    });
    if (!saved.count) return { ok: false, message: `${style} is not in the list.` };
    const used =
      parsed.value == null
        ? `the Settings markup (${percentFor(null, settings?.pricingPercent ?? undefined)}%)`
        : `its own markup of ${parsed.value}%`;
    try {
      const { sent, skipped } = await repriceStyle(admin, shop, style);
      return {
        ok: true,
        message:
          `${style} now uses ${used}.` +
          (sent ? ` Prices updated in Shopify for ${sent} variants.` : " It will be used when the style is imported.") +
          (skipped ? ` ${skipped} skipped (no valid cost from Premium).` : ""),
      };
    } catch (error) {
      return {
        ok: false,
        message: `${style} now uses ${used}, but Shopify prices were not updated (${error.message}). Click Full check to send them.`,
      };
    }
  }
  if (intent === "sync") return runPremiumSync(admin, shop); // only what Premium changed
  if (intent === "fullSync") return runPremiumSync(admin, shop, { full: true }); // re-send everything
  if (intent === "upload") return uploadAction(shop, form.get("sheet"));
  return { ok: false, message: "Unknown action." };
};

async function uploadAction(shop, file) {
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, message: "Choose a sheet first." };
  if (file.size > 5_000_000)
    return { ok: false, message: "The sheet must be smaller than 5 MB." };
  try {
    const { codes, skipped, tagsByCode } = await readStyleSheet(file);
    let added = 0;
    let revived = 0;
    for (const style of codes) {
      // Extra sheet columns → tags on the product (like Trends: the latest upload wins)
      const sheetTags = JSON.stringify(tagsByCode[style] ?? []);
      const existing = await prisma.premiumStyle.findUnique({
        where: { shop_style: { shop, style } },
      });
      if (!existing) {
        await prisma.premiumStyle.create({ data: { shop, style, sheetTags } });
        added++;
      } else if (existing.status === "REMOVED") {
        // Deleted in Shopify earlier; uploading it again means staff want it back.
        await prisma.premiumStyle.update({
          where: { id: existing.id },
          data: { status: "PENDING", lastError: null, sheetTags },
        });
        revived++;
      } else {
        await prisma.premiumStyle.update({
          where: { id: existing.id },
          data: { sheetTags },
        });
      }
    }
    const shownSkips = skipped
      .slice(0, 5)
      .map((s) => (s.length > 25 ? s.slice(0, 25) + "…" : s));
    return {
      ok: skipped.length === 0,
      message:
        `${codes.length} codes read · ${added} new` +
        (revived ? ` · ${revived} brought back` : "") +
        ` · ${codes.length - added - revived} already in the list` +
        (skipped.length
          ? ` · ${skipped.length} skipped (not a style code: ${shownSkips.join(", ")}${skipped.length > 5 ? ", …" : ""})`
          : "") +
        (added + revived ? ". Next: Fetch from Premium." : ""),
    };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

// Fetch from Premium (all fetchable styles, or only the ticked ones). Logged in Activity.
async function fetchAction(admin, shop, only = null) {
  const rows = await prisma.premiumStyle.findMany({
    where: {
      shop,
      status: { in: FETCHABLE },
      ...(only ? { style: { in: only } } : {}),
    },
    select: { style: true },
  });
  if (!rows.length) {
    return {
      ok: false,
      message: only
        ? "None of the ticked styles can be fetched (deleted in Shopify?)."
        : "No styles to fetch. Upload a sheet first.",
    };
  }
  const log = await prisma.premiumSyncLog.create({
    data: { shop, job: "fetch", checked: rows.length },
  });
  try {
    const result = await fetchStylesFromPremium(
      shop,
      rows.map((r) => r.style),
    );
    // Like Trends: a style Premium removed → its Shopify product goes to Draft (never deleted)
    await setProductsDraft(
      admin,
      result.discontinued.map((d) => d.productId),
    );
    const message =
      `${result.fetched} fetched · ${result.failed} failed` +
      (result.failedStyles.length
        ? ` (${result.failedStyles.join(", ")})`
        : "") +
      (result.discontinued.length
        ? ` · ${result.discontinued.length} removed by Premium, set to Draft (${result.discontinued.map((d) => d.style).join(", ")})`
        : "") +
      (result.fetched ? ". Next: Import to Shopify." : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        updated: result.fetched,
        failed: result.failed,
        message,
      },
    });
    await saveLogDetails(
      log.id,
      styleDetails({
        fetched: result.fetchedStyles,
        discontinued: result.discontinued.map((d) => d.style),
        failed: result.failedStyles,
      }),
    );
    return { ok: result.failed === 0, message };
  } catch (error) {
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        failed: Math.max(1, rows.length),
        message: error.message,
      }, // ≥ 1 = shown as failed
    });
    return { ok: false, message: error.message };
  }
}

// Import to Shopify (20 per click; all importable styles, or only the ticked ones).
async function importAction(admin, shop, only = null) {
  const count = await prisma.premiumStyle.count({
    where: {
      shop,
      status: { in: IMPORTABLE },
      ...(only ? { style: { in: only } } : {}),
    },
  });
  if (!count) {
    return {
      ok: false,
      message: only
        ? "None of the ticked styles is fetched yet. Fetch them first."
        : "Nothing to import. Fetch from Premium first.",
    };
  }
  const log = await prisma.premiumSyncLog.create({
    data: { shop, job: "import", checked: count },
  });
  try {
    const result = await importStylesToShopify(admin, shop, only);
    const message =
      `${result.created} created · ${result.updated} updated · ${result.failed} failed` +
      (result.failedStyles.length
        ? ` (${result.failedStyles.join(", ")} – see the Problem text in the table)`
        : "") +
      (result.remaining
        ? ` · ${result.remaining} left – click Import again`
        : "");
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        checked: result.created + result.updated + result.failed,
        updated: result.created + result.updated,
        failed: result.failed,
        message,
      },
    });
    await saveLogDetails(
      log.id,
      styleDetails({ imported: result.items, failed: result.failedItems }),
    );
    return { ok: result.failed === 0, message };
  } catch (error) {
    await prisma.premiumSyncLog.update({
      where: { id: log.id },
      data: {
        finishedAt: new Date(),
        failed: Math.max(1, count),
        message: error.message,
      }, // ≥ 1 = shown as failed
    });
    return { ok: false, message: error.message };
  }
}

// "gid://shopify/Product/123" → opens the product in Shopify admin
const adminProductUrl = (gid) =>
  `shopify://admin/products/${gid.split("/").pop()}`;
const money = (n) => `$${Number(n).toFixed(2)}`;

/* eslint-disable react/prop-types -- small page-only components (Trends' Modal pattern) */
// Pop-up window like Trends' Modal (drawn over the page, closes on the backdrop or ×)
function Modal({
  title,
  eyebrow = "Product operations",
  onClose,
  children,
  wide = false,
}) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="pa-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className={`pa-modal${wide ? " pa-modal--wide" : " pa-modal--compact"}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="pa-modal-header">
          <div>
            <p className="pa-eyebrow">{eyebrow}</p>
            <h2>{title}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="pa-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// Per-style markup pop-up (like Trends' "Product settings for …"): empty = Settings markup
function MarkupModal({ row, globalMarkup, rule, busy, onClose, onSave }) {
  const [value, setValue] = useState(row.markupPercent ?? "");
  const word = rule === "margin" ? "margin" : "markup";
  return (
    <Modal title={`Pricing for ${row.style}`} eyebrow="Product settings" onClose={onClose}>
      <form
        className="pa-markup-form"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(String(value).trim());
        }}
      >
        <label className="pa-field">
          <span>Own {word} for this style (%)</span>
          <input
            className="pa-input"
            type="number"
            min="0"
            max={rule === "margin" ? "99.99" : "1000"}
            step="0.01"
            value={value}
            placeholder={`${globalMarkup ?? 40}% from Settings`}
            onChange={(e) => setValue(e.target.value)}
          />
          <small>
            Leave empty to use the Settings {word} ({globalMarkup ?? 40}%). Saving updates this
            product&apos;s prices in Shopify straight away; the 15-minute sync and Full check keep
            using it.
          </small>
        </label>
        <div className="pa-modal-actions">
          <s-button onClick={onClose} disabled={busy || undefined}>
            Cancel
          </s-button>
          {row.markupPercent != null ? (
            <s-button disabled={busy || undefined} onClick={() => onSave("")}>
              Use Settings {word}
            </s-button>
          ) : null}
          <s-button variant="primary" type="submit" loading={busy || undefined}>
            Save
          </s-button>
        </div>
      </form>
    </Modal>
  );
}

// Check issues pop-up (like Trends' SyncAuditModal): summary, then one line per problem.
// Repairable ones are ticked; "Manual review" ones can't be ticked (a re-import can't fix them safely).
function AuditModal({ audit, ticks, setTicks, busy, onClose, onRepair }) {
  const repairable = audit.issues.filter((i) => i.action === "repair").map((i) => i.style);
  const allTicked = repairable.length > 0 && repairable.every((s) => ticks.includes(s));
  const toggle = (style, on) =>
    setTicks((t) => (on ? [...new Set([...t, style])] : t.filter((s) => s !== style)));
  return (
    <Modal title="Check issues" eyebrow="Shopify check" onClose={onClose} wide>
      <div className="pa-audit__summary">
        <div><span>Styles checked</span><strong>{audit.checked}</strong></div>
        <div><span>Premium products in Shopify</span><strong>{audit.inShopify}</strong></div>
        <div><span>Correct</span><strong>{audit.healthy}</strong></div>
        <div className={audit.issues.length ? "is-warning" : "is-healthy"}>
          <span>Need attention</span><strong>{audit.issues.length}</strong>
        </div>
      </div>
      {audit.lastRepair ? (
        <div className="pa-audit__result">
          <s-banner tone={audit.lastRepair.ok ? "success" : "warning"}>
            {audit.lastRepair.message}
            {audit.issues.length
              ? " · The list below is the new check after the repair."
              : ""}
          </s-banner>
        </div>
      ) : null}
      {audit.issues.length ? (
        <>
          <p className="pa-confirm-copy">
            Repair fetches the ticked styles from Premium again and re-imports them, one at a
            time. Nothing is deleted, and Shopify is checked again when it finishes. Keep this
            tab open while it runs.
          </p>
          <label className="pa-audit__all">
            <input
              type="checkbox"
              checked={allTicked}
              disabled={!repairable.length || busy}
              onChange={(e) => setTicks(e.target.checked ? repairable : [])}
            />
            <strong>Tick all repairable ({repairable.length})</strong>
            <s-badge tone="warning">{ticks.length} ticked</s-badge>
          </label>
          <div className="pa-audit__list">
            {audit.issues.map((i) => (
              <label key={i.key} className={`pa-audit__item${i.action === "repair" ? "" : " is-disabled"}`}>
                <input
                  type="checkbox"
                  disabled={i.action !== "repair" || busy}
                  checked={ticks.includes(i.style)}
                  onChange={(e) => toggle(i.style, e.target.checked)}
                />
                <span className="pa-code">{i.style}</span>
                <span className="pa-audit__copy">
                  <strong>{i.title}</strong>
                  <small>{i.reasons.join(" · ")}</small>
                </span>
                <span className="pa-badge-keep">
                  <s-badge tone={i.action === "repair" ? "critical" : "info"}>{i.label}</s-badge>
                </span>
              </label>
            ))}
          </div>
        </>
      ) : (
        <s-banner tone="success">{audit.message}</s-banner>
      )}
      <div className="pa-modal-actions">
        <s-button onClick={onClose}>Close</s-button>
        {audit.issues.length ? (
          <s-button
            variant="primary"
            disabled={!ticks.length || busy || undefined}
            onClick={() => onRepair(ticks)}
          >
            Repair ticked ({ticks.length})
          </s-button>
        ) : null}
      </div>
    </Modal>
  );
}

// Variant details pop-up (like Trends' "Details"): colours × sizes with stock and prices
function DetailsModal({ row, markup, onClose }) {
  return (
    <Modal
      title={`${row.title ?? row.style} (${row.style})`}
      eyebrow="Variant details"
      onClose={onClose}
      wide
    >
      <p className="pa-confirm-copy">
        {row.variants} variants in {row.details.length} colour(s) · stock{" "}
        {row.stock.toLocaleString("en-NZ")} · price = Premium cost (ex GST) +{" "}
        {markup ?? "?"}% markup. Shopify SKU = {row.style}; the Premium SKU is
        kept in a hidden field for syncing.
      </p>
      {row.details.map((g) => (
        <div key={g.colour} className="pa-table-wrap">
          <table className="pa-table">
            <thead>
              <tr>
                <th>
                  {g.colour} · {g.stock.toLocaleString("en-NZ")} in stock
                </th>
                <th>Premium SKU</th>
                <th>Stock</th>
                <th>Cost (ex GST)</th>
                <th>Price (ex GST)</th>
                <th>In Shopify</th>
              </tr>
            </thead>
            <tbody>
              {g.sizes.map((v) => (
                <tr key={v.sku}>
                  <td>{v.size}</td>
                  <td>
                    <span className="pa-code">{v.sku}</span>
                  </td>
                  <td>{v.removed ? "Discontinued" : v.stock}</td>
                  <td>{v.cost ? money(v.cost) : "—"}</td>
                  <td>{v.price ? money(v.price) : "—"}</td>
                  <td>{v.linked ? "✓" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <div className="pa-modal-actions">
        <s-button onClick={onClose}>Close</s-button>
      </div>
    </Modal>
  );
}

// Confirm pop-up for actions that change Shopify (like Trends' ConfirmModal)
function ConfirmModal({ value, busy, onCancel, onConfirm }) {
  // Deleting can't be undone: those pop-ups ask staff to type a word first
  const [typed, setTyped] = useState("");
  const needsWord = Boolean(value.typeToConfirm);
  const wordOk = !needsWord || typed.trim().toUpperCase() === value.typeToConfirm;
  return (
    <Modal title={value.title} onClose={onCancel}>
      <p className="pa-confirm-copy">{value.body}</p>
      {needsWord ? (
        <label className="pa-field pa-confirm-word">
          Type {value.typeToConfirm} to confirm
          <input
            className="pa-input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
          />
        </label>
      ) : null}
      <div className="pa-modal-actions">
        <s-button onClick={onCancel} disabled={busy || undefined}>
          Cancel
        </s-button>
        <s-button
          variant="primary"
          tone={value.critical ? "critical" : undefined}
          loading={busy || undefined}
          disabled={!wordOk || undefined}
          onClick={() => wordOk && onConfirm()}
        >
          {value.confirmLabel}
        </s-button>
      </div>
    </Modal>
  );
}
/* eslint-enable react/prop-types */

const STORE_BADGE = {
  ACTIVE: { label: "Active", tone: "success" },
  DRAFT: { label: "Draft", tone: "warning" },
  ARCHIVED: { label: "Archived", tone: "neutral" },
};

// ---------- The page (F5: the Trends Products look) ----------
export default function PremiumStylesPage() {
  const data = useLoaderData();
  const { rows, filters, paging, counts, attention, allCount, lastSync } = data;
  const actionResult = useActionData();
  const navigation = useNavigation();
  const submit = useSubmit();
  const revalidator = useRevalidator();
  // "Import all" like Trends' "Sync all": one style per request, with a progress bar
  const [run, setRun] = useState(null); // { total, done, created, updated, failed, current }
  const [runResult, setRunResult] = useState(null);
  const stopRef = useRef(false);
  // Full check in batches (21 Dec 2026): { label, total, done, checked, failedProducts, current }
  const [syncRun, setSyncRun] = useState(null);
  const result = runResult ?? actionResult;
  const resultRef = useResultNotice(result);
  const busy = navigation.state === "submitting" || Boolean(run) || Boolean(syncRun);
  const working = busy ? navigation.formData?.get("intent") : null;
  const workingStyles = busy
    ? (navigation.formData?.getAll("styles") ?? [])
    : [];

  const [selected, setSelected] = useState([]);
  const [confirm, setConfirm] = useState(null);
  const [detailsRow, setDetailsRow] = useState(null);
  const [markupRow, setMarkupRow] = useState(null); // per-style markup pop-up
  const [fileName, setFileName] = useState("");
  // After an action finishes: close the pop-up; after a removal, forget the ticks
  useEffect(() => {
    if (navigation.state === "idle") {
      setConfirm(null);
      setMarkupRow(null);
    }
    if (navigation.state === "submitting") setRunResult(null); // a newer click replaces it
  }, [navigation.state]);
  // Warn before leaving the page while Import all is running (it stops when the tab closes)
  useEffect(() => {
    if (!run && !syncRun) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [run, syncRun]);

  // Full check like Import all: a few products per request with a progress bar
  const fullCheck = async () => {
    setRunResult(null);
    stopRef.current = false;
    let outcome;
    try {
      outcome = await runSyncBatches({
        mode: "full",
        onProgress: (state) => setSyncRun(state),
        shouldStop: () => stopRef.current,
      });
    } catch (error) {
      outcome = { ok: false, message: `Full check failed: ${error.message}` };
    }
    setSyncRun(null);
    setRunResult(outcome);
    revalidator.revalidate();
  };

  // JSON calls to app.import-one.jsx (Import all, Check issues, Repair)
  const post = async (fields) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    const response = await fetch("/app/import-one", {
      method: "POST",
      body: fd,
      headers: { Accept: "application/json" },
    });
    const type = response.headers.get("content-type") || "";
    if (!type.includes("json"))
      throw new Error(`The server did not answer (HTTP ${response.status})`);
    return response.json();
  };

  // Check issues like Trends: read-only list in a pop-up; Repair = fetch + import the ticked ones
  const [audit, setAudit] = useState(null);
  const [auditTicks, setAuditTicks] = useState([]);
  const [checking, setChecking] = useState(false);
  // lastRepair = the Repair result, shown at the top of the pop-up when it opens again
  const checkIssues = async (lastRepair = null) => {
    setChecking(true);
    if (!lastRepair) setRunResult(null);
    try {
      const answer = await post({ intent: "audit" });
      if (!answer.ok) setRunResult(answer);
      else {
        setAudit({ ...answer.audit, lastRepair });
        setAuditTicks(answer.audit.issues.filter((i) => i.action === "repair").map((i) => i.style));
      }
    } catch (error) {
      setRunResult({ ok: false, message: error.message });
    }
    setChecking(false);
  };
  const repair = async (styles) => {
    setAudit(null);
    const outcome = await importAll(styles);
    await checkIssues(outcome); // check again after the repair, like Trends
  };

  // repairStyles = list of style codes for Repair (fetch from Premium first); none = Import all
  const importAll = async (repairStyles = null) => {
    setConfirm(null);
    setRunResult(null);
    stopRef.current = false;
    const label = repairStyles ? "Repair" : "Import all";
    let start;
    try {
      start = await post(
        repairStyles
          ? { intent: "start", styles: repairStyles.join(",") }
          : { intent: "start" },
      );
    } catch (error) {
      const failed = { ok: false, message: error.message };
      setRunResult(failed);
      return failed;
    }
    if (!start.ok) {
      setRunResult(start);
      return start;
    }
    const state = { label, total: start.styles.length, done: 0, created: 0, updated: 0, failed: 0, current: "" };
    setRun({ ...state });
    let stopReason = "";
    for (const style of start.styles) {
      if (stopRef.current) {
        stopReason = "stopped";
        break;
      }
      state.current = style;
      setRun({ ...state });
      try {
        const one = await post({
          intent: "one",
          style,
          logId: start.logId,
          fetch: repairStyles ? "1" : "0",
        });
        if (one.stop) {
          stopReason = one.message;
          break;
        }
        if (one.outcome === "created") state.created++;
        else if (one.outcome === "updated") state.updated++;
        else if (one.outcome === "failed") state.failed++;
      } catch {
        // Lost answer (e.g. the app was waking up): count it as failed and carry on, like Trends
        state.failed++;
      }
      state.done++;
      setRun({ ...state });
      if (state.done % 10 === 0) revalidator.revalidate();
    }
    let message;
    try {
      const fin = await post({ intent: "finish", logId: start.logId, stopped: stopReason ? "1" : "0" });
      message = fin.message;
    } catch {
      message = `${label}: ${state.created} created · ${state.updated} updated · ${state.failed} failed`;
    }
    if (stopReason && stopReason !== "stopped") message = `${message} – stopped: ${stopReason}`;
    if (state.done < state.total) message += ` · ${state.total - state.done} not done – click ${label} again`;
    setRun(null);
    const outcome = { ok: state.failed === 0 && !stopReason, message };
    setRunResult(outcome);
    revalidator.revalidate();
    return outcome;
  };
  const askImportAll = () =>
    setConfirm({
      run: () => importAll(),
      title: `Import all ${importable} styles to Shopify?`,
      body:
        `New styles are created and the ones already in Shopify are updated, one at a time (like Trends' Sync all). ` +
        `Keep this tab open until it finishes; you can stop at any time and the styles done so far stay done.`,
      confirmLabel: "Start import",
    });
  useEffect(() => {
    if (result?.ok) setSelected([]);
  }, [result]);

  const importable = (counts.FETCHED ?? 0) + (counts.IMPORTED ?? 0);
  const imported = counts.IMPORTED ?? 0;
  const pageStyles = rows.map((r) => r.style);
  const allChecked =
    pageStyles.length > 0 && pageStyles.every((s) => selected.includes(s));
  const pageLink = (page) => {
    const p = new URLSearchParams({
      q: filters.q,
      status: filters.status,
      sort: filters.sort,
      page: String(page),
    });
    return `/app/upload?${p}`;
  };
  // Send an action for some styles (like Trends' submit(intent, ids))
  const send = (intent, styles, extra = {}) => {
    const fd = new FormData();
    fd.set("intent", intent);
    for (const s of styles) fd.append("styles", s);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    submit(fd, { method: "post" });
  };
  const askStatus = (styles, status) => {
    if (!status) return;
    setConfirm({
      intent: "storeStatus",
      styles,
      extra: { status },
      title: `Set ${styles.length} product(s) to ${status === "ACTIVE" ? "Active" : "Draft"}?`,
      body:
        status === "ACTIVE"
          ? "The Shopify product(s) become visible on the ticked sales channels."
          : "The Shopify product(s) are hidden from customers. Like Trends, the daily refresh makes them Active again while Premium still sells the style.",
      confirmLabel: status === "ACTIVE" ? "Set Active" : "Set Draft",
    });
  };
  const askRemove = (styles) =>
    setConfirm({
      intent: "remove",
      styles,
      critical: true,
      title: `Remove ${styles.length} style(s) from the list?`,
      body: "Their Shopify products are set to Draft and kept (never deleted); the app stops updating them. Upload the code again to bring a style back to the same product.",
      confirmLabel: "Set to Draft + remove from list",
    });
  // Delete from Shopify (18 Dec 2026, like Trends): permanent, so type DELETE to confirm
  const askDelete = (styles, keepInList) =>
    setConfirm({
      intent: keepInList ? "deleteShopifyOnly" : "deleteShopifyAndList",
      styles,
      critical: true,
      typeToConfirm: "DELETE",
      title: keepInList
        ? `Delete ${styles.length} product(s) from Shopify, keep them in the list?`
        : `Delete ${styles.length} product(s) from Shopify and from the list?`,
      body:
        `This PERMANENTLY deletes the Shopify product${styles.length > 1 ? "s" : ""} for ${styles.slice(0, 10).join(", ")}${styles.length > 10 ? ", …" : ""}: photos, variants, sales history links and SEO address are gone and can't be restored. ` +
        (keepInList
          ? "The styles stay in this list as \"Deleted in Shopify\" and are not re-created by the timers; upload the code again to make a new product."
          : "The styles and their SKUs are also removed from this list.") +
        " Only products made by this app are deleted. To just hide a product, use Set status → Draft or Remove instead.",
      confirmLabel: keepInList ? "Delete from Shopify" : "Delete from Shopify + list",
    });
  const askPublish = (styles) =>
    setConfirm({
      intent: "publishOnline",
      styles,
      title: `Publish ${styles.length} product(s) to the Online Store?`,
      body: "Imported products are published to the Online Store sales channel. Draft products stay hidden until they are Active.",
      confirmLabel: "Confirm publish",
    });

  const actions = [
    {
      intent: "fetch",
      label: "Fetch from Premium",
      busyLabel: "Fetching…",
      hint: "Get colours, sizes, prices and stock",
    },
    {
      intent: "import",
      variant: "primary",
      label: `Import all (${importable})`,
      busyLabel: "Importing…",
      hint: "Create or update the Shopify products, one by one",
      disabled: importable === 0,
      onClick: askImportAll,
    },
    {
      intent: "sync",
      label: "Sync now",
      busyLabel: "Syncing…",
      hint: "Only Premium's latest changes",
      disabled: imported === 0,
    },
    {
      intent: "fullSync",
      label: "Full check",
      busyLabel: "Checking everything…",
      hint: "Re-send every stock level and price",
      disabled: imported === 0,
      onClick: fullCheck,
    },
    {
      intent: "audit",
      label: "Check issues",
      busyLabel: "Checking Shopify…",
      hint: "Find missing or wrongly linked products",
      disabled: allCount === 0,
      onClick: () => checkIssues(),
      loading: checking,
    },
  ];
  const metrics = [
    ["Premium styles", allCount, "From all uploaded sheets", "info"],
    [
      "Ready to import",
      counts.FETCHED ?? 0,
      `${counts.PENDING ?? 0} still to fetch`,
      "warning",
    ],
    ["In Shopify", imported, "Stock & prices every 15 min", "success"],
    [
      "Needs attention",
      attention,
      "Failed, deleted or with a problem",
      attention ? "critical" : "success",
    ],
  ];

  return (
    <s-page heading="Premium styles" inlineSize="large">
      <div className="pa-shell">
        {result ? (
          <s-banner ref={resultRef} tone={result.ok ? "success" : "critical"}>
            {result.message}
          </s-banner>
        ) : null}

        <section className="pa-metrics">
          {metrics.map(([label, value, hint, tone]) => (
            <div className="pa-metric" key={label}>
              <div className="pa-metric__top">
                <span>{label}</span>
                <span className={`pa-metric__dot pa-metric__dot--${tone}`} />
              </div>
              <strong>{Number(value).toLocaleString("en-NZ")}</strong>
              <small className="pa-dashboard-metric__hint">{hint}</small>
            </div>
          ))}
        </section>

        {/* Product management: every action in one place */}
        <div className="pa-card">
          <div className="pa-card__header">
            <div>
              <h3>Product management</h3>
              <p>
                New uploads are fetched and imported by themselves every 30
                minutes, and stock and prices update every 15 minutes. Use these
                buttons to do it straight away.
              </p>
            </div>
          </div>
          <div className="pa-card__body pa-pm">
            <Form
              method="post"
              encType="multipart/form-data"
              className="pa-pm__upload"
            >
              <input type="hidden" name="intent" value="upload" />
              <label className="pa-file">
                <span className="pa-file__icon" aria-hidden="true">
                  ↑
                </span>
                <span className="pa-file__text">
                  <strong>{fileName || "Choose a sheet"}</strong>
                  <small>
                    {fileName
                      ? "Ready to upload"
                      : '.xlsx or .csv with a "style" column'}
                  </small>
                </span>
                <input
                  className="pa-file__input"
                  type="file"
                  name="sheet"
                  accept=".xlsx,.csv,.txt"
                  required
                  aria-label="Sheet of style codes"
                  onChange={(e) =>
                    setFileName(e.currentTarget.files?.[0]?.name ?? "")
                  }
                />
              </label>
              <s-button
                type="submit"
                variant="primary"
                disabled={busy || !fileName || undefined}
                loading={working === "upload" || undefined}
              >
                Upload sheet
              </s-button>
            </Form>
            <div className="pa-pm__actions">
              {actions.map((a) =>
                a.onClick ? (
                  <div key={a.intent} className="pa-pm__action">
                    <s-button
                      variant={a.variant}
                      disabled={busy || checking || a.disabled || undefined}
                      loading={(a.intent === "audit" ? checking : a.intent === "fullSync" ? syncRun : run) || undefined}
                      onClick={a.onClick}
                    >
                      {(a.intent === "audit" ? checking : a.intent === "fullSync" ? syncRun : run) ? a.busyLabel : a.label}
                    </s-button>
                    <small>{a.hint}</small>
                  </div>
                ) : (
                  <Form method="post" key={a.intent} className="pa-pm__action">
                    <input type="hidden" name="intent" value={a.intent} />
                    <s-button
                      type="submit"
                      variant={a.variant}
                      disabled={busy || a.disabled || undefined}
                      loading={working === a.intent || undefined}
                    >
                      {working === a.intent ? a.busyLabel : a.label}
                    </s-button>
                    <small>{a.hint}</small>
                  </Form>
                ),
              )}
            </div>
            {run ? (
              <div className="pa-progress" role="status" aria-live="polite">
                <div className="pa-progress__top">
                  <strong>
                    {run.label === "Repair" ? "Repairing" : "Importing to Shopify"}: {run.done} of {run.total} (
                    {Math.round((run.done / Math.max(1, run.total)) * 100)}%)
                  </strong>
                  <s-button
                    tone="critical"
                    disabled={stopRef.current || undefined}
                    onClick={() => {
                      stopRef.current = true;
                      setRun((r) => (r ? { ...r } : r));
                    }}
                  >
                    {stopRef.current ? "Stopping after this style…" : "Stop"}
                  </s-button>
                </div>
                <div className="pa-progress__bar">
                  <span style={{ width: `${(run.done / Math.max(1, run.total)) * 100}%` }} />
                </div>
                <small>
                  {run.created} created · {run.updated} updated · {run.failed} failed
                  {run.current ? ` · now: ${run.current}` : ""} · keep this tab open
                </small>
              </div>
            ) : null}
            {syncRun ? (
              <div className="pa-progress" role="status" aria-live="polite">
                <div className="pa-progress__top">
                  <strong>
                    {syncRun.label}: {syncRun.done} of {syncRun.total} products (
                    {Math.round((syncRun.done / Math.max(1, syncRun.total)) * 100)}%)
                  </strong>
                  <s-button
                    tone="critical"
                    disabled={stopRef.current || undefined}
                    onClick={() => {
                      stopRef.current = true;
                      setSyncRun((r) => (r ? { ...r } : r));
                    }}
                  >
                    {stopRef.current ? "Stopping after these products…" : "Stop"}
                  </s-button>
                </div>
                <div className="pa-progress__bar">
                  <span style={{ width: `${(syncRun.done / Math.max(1, syncRun.total)) * 100}%` }} />
                </div>
                <small>
                  {syncRun.checked.toLocaleString("en-NZ")} SKUs checked · {syncRun.failedProducts} products failed
                  {syncRun.current ? ` · now: ${syncRun.current}` : ""} · keep this tab open
                </small>
              </div>
            ) : null}
            <p className="pa-card__meta">
              Last sync:{" "}
              {lastSync
                ? `${nzDateTime(lastSync.startedAt)} — ${lastSync.message ?? "still running…"}`
                : "never"}
            </p>
          </div>
        </div>

        {/* Styles table, like Trends Products */}
        <div className="pa-card">
          <div className="pa-card__header">
            <div>
              <h3>Styles ({paging.total.toLocaleString("en-NZ")})</h3>
              <p>
                Search by style code or title. Tick rows for bulk actions; the
                Store status column changes the product in Shopify.
              </p>
            </div>
          </div>
          <div className="pa-card__body">
            <Form method="get" className="pa-toolbar pa-toolbar--styles">
              <input
                className="pa-input"
                type="search"
                name="q"
                defaultValue={filters.q}
                placeholder="Style code or title"
                aria-label="Search"
              />
              <select
                className="pa-input"
                name="status"
                defaultValue={filters.status}
                aria-label="Status"
              >
                {STATUS_FILTERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                className="pa-input"
                name="sort"
                defaultValue={filters.sort}
                aria-label="Order"
              >
                {Object.entries(SORTS).map(([value, [label]]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <s-button type="submit">Apply filters</s-button>
            </Form>

            {data.storeStatusError ? (
              <s-banner tone="warning">
                Shopify statuses could not be read: {data.storeStatusError}
              </s-banner>
            ) : null}

            {selected.length > 0 && (
              <div className="pa-bulkbar">
                <strong>{selected.length} selected</strong>
                <s-button
                  disabled={busy || undefined}
                  loading={working === "fetchSelected" || undefined}
                  onClick={() => send("fetchSelected", selected)}
                >
                  Fetch details
                </s-button>
                <s-button
                  disabled={busy || undefined}
                  loading={working === "importSelected" || undefined}
                  onClick={() => send("importSelected", selected)}
                >
                  Sync to Shopify
                </s-button>
                <s-button
                  disabled={busy || undefined}
                  onClick={() => askPublish(selected)}
                >
                  Publish Online Store
                </s-button>
                <label className="pa-bulk-status-control">
                  <span>Store status</span>
                  <span className="pa-status-select-shell">
                    <select
                      value=""
                      disabled={busy}
                      onChange={(e) => askStatus(selected, e.target.value)}
                    >
                      <option value="" disabled>
                        Set status…
                      </option>
                      <option value="ACTIVE">Active</option>
                      <option value="DRAFT">Draft</option>
                    </select>
                  </span>
                </label>
                <s-button
                  tone="critical"
                  disabled={busy || undefined}
                  onClick={() => askRemove(selected)}
                >
                  Remove
                </s-button>
                <s-button
                  tone="critical"
                  variant="secondary"
                  disabled={busy || undefined}
                  onClick={() => askDelete(selected, false)}
                >
                  Delete from Shopify + list
                </s-button>
                <s-button
                  tone="critical"
                  variant="secondary"
                  disabled={busy || undefined}
                  onClick={() => askDelete(selected, true)}
                >
                  Delete from Shopify only
                </s-button>
                <s-button variant="tertiary" onClick={() => setSelected([])}>
                  Clear
                </s-button>
              </div>
            )}

            {rows.length === 0 ? (
              <div className="pa-empty">
                {allCount === 0
                  ? "No styles yet. Upload a sheet of Premium style codes to start."
                  : "No styles match these filters."}
              </div>
            ) : (
              <div className="pa-table-wrap">
                <table className="pa-table pa-products-table">
                  <colgroup>
                    <col className="pa-col-select" />
                    <col className="pa-col-count" />
                    <col className="pa-col-product" />
                    <col className="pa-col-updated" />
                    <col className="pa-col-markup" />
                    <col className="pa-col-status" />
                    <col className="pa-col-shopify-status" />
                    <col className="pa-col-sync" />
                    <col className="pa-col-details" />
                    <col className="pa-col-actions" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          aria-label="Select all styles on this page"
                          checked={allChecked}
                          onChange={() =>
                            setSelected(
                              allChecked
                                ? selected.filter(
                                    (s) => !pageStyles.includes(s),
                                  )
                                : [...new Set([...selected, ...pageStyles])],
                            )
                          }
                        />
                      </th>
                      <th>#</th>
                      <th className="pa-heading-product">Product</th>
                      <th className="pa-heading-updated">Updated</th>
                      <th>Pricing (ex GST)</th>
                      <th className="pa-heading-centered">Sync state</th>
                      <th className="pa-heading-centered">Store status</th>
                      <th>Stock</th>
                      <th>Details</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, index) => {
                      const badge = STATUS_BADGE[r.status] ?? {
                        label: r.status,
                        tone: "neutral",
                      };
                      const rowBusy = workingStyles.includes(r.style);
                      return (
                        <tr key={r.style}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${r.style}`}
                              checked={selected.includes(r.style)}
                              onChange={(e) =>
                                setSelected(
                                  e.target.checked
                                    ? [...new Set([...selected, r.style])]
                                    : selected.filter((s) => s !== r.style),
                                )
                              }
                            />
                          </td>
                          <td>
                            <span className="pa-row-count">
                              {(paging.page - 1) * PAGE_SIZE + index + 1}
                            </span>
                          </td>
                          <td>
                            <div className="pa-product">
                              <span className="pa-thumb">
                                {r.photo ? <img src={r.photo} alt="" /> : "—"}
                              </span>
                              <span className="pa-product__name">
                                <strong className="pa-product__title">
                                  {r.title ?? "Details not fetched"}
                                </strong>
                                <small className="pa-product__sub">
                                  SKU: {r.style}
                                  {r.variants
                                    ? ` · ${r.variants} variants`
                                    : ""}
                                  {r.discontinued
                                    ? ` (${r.discontinued} discontinued)`
                                    : ""}
                                </small>
                              </span>
                            </div>
                          </td>
                          <td className="pa-updated-cell">
                            {nzDateTime(r.updatedAt)}
                          </td>
                          <td>
                            {/* Like Trends: click the price to set this style's own markup */}
                            <button
                              type="button"
                              className="pa-markup-button"
                              disabled={busy || undefined}
                              onClick={() => setMarkupRow(r)}
                              aria-label={`Set the markup for ${r.style}`}
                            >
                              <span>
                                {r.priceFrom == null
                                  ? "—"
                                  : r.priceFrom === r.priceTo
                                    ? money(r.priceFrom)
                                    : `${money(r.priceFrom)} – ${money(r.priceTo)}`}
                                <small className="pa-product__sub">
                                  Markup {r.markupPercent ?? data.markup ?? "?"}% ·{" "}
                                  {r.markupPercent == null ? "Global" : "Own"}
                                </small>
                              </span>
                              <span className="pa-markup-button__arrow" aria-hidden="true">›</span>
                            </button>
                          </td>
                          <td className="pa-cell-centered">
                            <div className="pa-sync-state-value">
                              <span className="pa-badge-keep">
                                <s-badge tone={badge.tone}>
                                  {badge.label}
                                </s-badge>
                              </span>
                            </div>
                            {r.problem ? (
                              <small className="pa-error">{r.problem}</small>
                            ) : null}
                          </td>
                          <td className="pa-cell-centered">
                            {r.storeStatus === "MISSING" ? (
                              <s-badge tone="critical">Deleted</s-badge>
                            ) : r.storeStatus ? (
                              <label className="pa-shopify-status-control">
                                <span className="pa-status-select-shell">
                                  <select
                                    aria-label={`Shopify status for ${r.style}`}
                                    className={`is-${r.storeStatus.toLowerCase()}`}
                                    value={
                                      ["ACTIVE", "DRAFT"].includes(
                                        r.storeStatus,
                                      )
                                        ? r.storeStatus
                                        : ""
                                    }
                                    disabled={busy}
                                    onChange={(e) =>
                                      askStatus([r.style], e.target.value)
                                    }
                                  >
                                    <option value="" disabled>
                                      {STORE_BADGE[r.storeStatus]?.label ?? "—"}
                                    </option>
                                    <option value="ACTIVE">Active</option>
                                    <option value="DRAFT">Draft</option>
                                  </select>
                                  {rowBusy && working === "storeStatus" ? (
                                    <span
                                      className="pa-inline-spinner"
                                      aria-label="Updating the Shopify status"
                                    />
                                  ) : null}
                                </span>
                              </label>
                            ) : (
                              <small className="pa-product__sub">
                                Not in Shopify
                              </small>
                            )}
                          </td>
                          <td>
                            {r.variants ? r.stock.toLocaleString("en-NZ") : "—"}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="pa-view-details-button"
                              disabled={!r.variants}
                              onClick={() => setDetailsRow(r)}
                            >
                              View
                            </button>
                          </td>
                          <td>
                            <div className="pa-row-actions">
                              {r.shopifyProductId &&
                              r.storeStatus !== "MISSING" ? (
                                <a
                                  className="pa-admin-product-link"
                                  href={adminProductUrl(r.shopifyProductId)}
                                  target="_top"
                                  rel="noreferrer"
                                  title="Open in Shopify"
                                >
                                  Open
                                </a>
                              ) : null}
                              <button
                                type="button"
                                className="pa-view-details-button pa-remove-button"
                                title="Remove from the list (product set to Draft, kept)"
                                disabled={busy}
                                onClick={() => askRemove([r.style])}
                              >
                                Remove
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="pa-inline-pagination">
              <small>{paging.total.toLocaleString("en-NZ")} results</small>
              <span>
                {paging.page > 1 ? (
                  <Link to={pageLink(paging.page - 1)}>‹ Previous</Link>
                ) : null}{" "}
                Page {paging.page} of {paging.pages}{" "}
                {paging.page < paging.pages ? (
                  <Link to={pageLink(paging.page + 1)}>Next ›</Link>
                ) : null}
              </span>
            </div>
          </div>
        </div>
      </div>

      {detailsRow ? (
        <DetailsModal
          row={detailsRow}
          markup={data.markup}
          onClose={() => setDetailsRow(null)}
        />
      ) : null}
      {markupRow ? (
        <MarkupModal
          row={markupRow}
          globalMarkup={data.markup}
          rule={data.pricingRule}
          busy={busy}
          onClose={() => !busy && setMarkupRow(null)}
          onSave={(value) =>
            send("styleMarkup", [], { style: markupRow.style, markup: value })
          }
        />
      ) : null}
      {audit ? (
        <AuditModal
          audit={audit}
          ticks={auditTicks}
          setTicks={setAuditTicks}
          busy={busy}
          onClose={() => setAudit(null)}
          onRepair={repair}
        />
      ) : null}
      {confirm ? (
        <ConfirmModal
          value={confirm}
          busy={busy}
          onCancel={() => !busy && setConfirm(null)}
          onConfirm={() =>
            confirm.run
              ? confirm.run()
              : send(confirm.intent, confirm.styles, confirm.extra)
          }
        />
      ) : null}
    </s-page>
  );
}
