import { useRef } from "react";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { readStyleSheet } from "../lib/sheet-import.server";
import { fetchStylesFromPremium } from "../lib/premium.server";
import {
  importStylesToShopify,
  setProductsDraft,
} from "../lib/premium-import.server";
import { runPremiumSync } from "../lib/premium-sync.server";
import { calculatePrice } from "../lib/premium-pricing";
import { productTitle } from "../lib/premium-product";
import { nzDateTime, STATUS_BADGE, stylePhoto } from "../lib/admin-format";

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
  const { session } = await authenticate.admin(request);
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
  const styles = await prisma.premiumStyle.findMany({
    where,
    orderBy: SORTS[sort][1],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  // Per-row details from the saved SKUs (only for the 25 rows on this page)
  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  const variants = await prisma.premiumVariant.findMany({
    where: { shop, style: { in: styles.map((s) => s.style) } },
    select: { style: true, cost: true, stock: true, removed: true },
  });
  const byStyle = new Map();
  for (const v of variants) {
    if (!byStyle.has(v.style)) byStyle.set(v.style, []);
    byStyle.get(v.style).push(v);
  }
  const priceOf = (cost) => {
    try {
      return Number(
        calculatePrice(cost, settings?.pricingRule, settings?.pricingPercent),
      );
    } catch {
      return null;
    }
  };
  const rows = styles.map((s) => {
    const list = byStyle.get(s.style) ?? [];
    const prices = list
      .filter((v) => !v.removed)
      .map((v) => priceOf(v.cost))
      .filter((p) => p != null);
    return {
      style: s.style,
      title: s.title ? productTitle({ style: s.style, title: s.title }) : null,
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
const money = (n) => `$${n.toFixed(2)}`;

// ---------- The page ----------
export default function PremiumStylesPage() {
  const { rows, filters, paging, counts, attention, allCount, lastSync } =
    useLoaderData();
  const result = useActionData();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  const working = busy ? navigation.formData?.get("intent") : null;
  const bulkForm = useRef(null);
  const bulkIntent = useRef(null);

  const importable = (counts.FETCHED ?? 0) + (counts.IMPORTED ?? 0);
  const imported = counts.IMPORTED ?? 0;
  const pageLink = (page) => {
    const p = new URLSearchParams({
      q: filters.q,
      status: filters.status,
      sort: filters.sort,
      page: String(page),
    });
    return `/app/upload?${p}`;
  };
  // Bulk buttons: set which action, then submit the table form (it carries the ticked rows)
  const submitBulk = (intent) => {
    bulkIntent.current.value = intent;
    bulkForm.current.requestSubmit();
  };
  const actions = [
    { intent: "fetch", label: "Fetch from Premium", busyLabel: "Fetching…" },
    {
      intent: "import",
      variant: "primary",
      label: `Import to Shopify (${importable})`,
      busyLabel: "Importing… (can take a minute)",
      disabled: importable === 0,
    },
    {
      intent: "sync",
      label: "Sync now",
      busyLabel: "Syncing…",
      disabled: imported === 0,
    },
    {
      intent: "fullSync",
      label: "Full check",
      busyLabel: "Checking everything…",
      disabled: imported === 0,
    },
  ];

  return (
    <s-page heading="Premium styles" inlineSize="large">
      {result ? (
        <s-banner tone={result.ok ? "success" : "critical"}>
          {result.message}
        </s-banner>
      ) : null}

      {/* Number cards */}
      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))"
        gap="base"
      >
        {[
          ["Premium styles", allCount, "From all uploaded sheets"],
          [
            "Ready to import",
            counts.FETCHED ?? 0,
            `${counts.PENDING ?? 0} still to fetch`,
          ],
          ["In Shopify", imported, "Stock & prices every 15 min"],
          ["Needs attention", attention, "Failed, deleted or with a problem"],
        ].map(([label, value, caption]) => (
          <s-box
            key={label}
            padding="base"
            background="base"
            border="base"
            borderRadius="base"
          >
            <s-stack gap="small-200">
              <s-text color="subdued">{label}</s-text>
              <s-heading fontSize="large-300">
                {value.toLocaleString("en-NZ")}
              </s-heading>
              <s-text color="subdued">{caption}</s-text>
            </s-stack>
          </s-box>
        ))}
      </s-grid>

      {/* Product management: every action in one place */}
      <s-section heading="Product management">
        <s-paragraph color="subdued">
          Upload a sheet with a &quot;style&quot; column: every 30 minutes the
          app fetches and imports new styles by itself (like Trends) and
          refreshes each product daily; stock and prices update every 15
          minutes. The buttons below do the same straight away.
        </s-paragraph>
        <s-stack gap="base">
          <Form method="post" encType="multipart/form-data">
            <input type="hidden" name="intent" value="upload" />
            <s-stack direction="inline" gap="base" alignItems="center">
              <input
                type="file"
                name="sheet"
                accept=".xlsx,.csv,.txt"
                required
                aria-label="Sheet of style codes"
              />
              <s-button
                type="submit"
                disabled={busy}
                loading={working === "upload"}
              >
                Upload sheet
              </s-button>
            </s-stack>
          </Form>
          <s-stack direction="inline" gap="small-200">
            {actions.map((a) => (
              <Form method="post" key={a.intent}>
                <input type="hidden" name="intent" value={a.intent} />
                <s-button
                  type="submit"
                  variant={a.variant}
                  disabled={busy || a.disabled}
                  loading={working === a.intent}
                >
                  {working === a.intent ? a.busyLabel : a.label}
                </s-button>
              </Form>
            ))}
          </s-stack>
          <s-text color="subdued">
            Sync now = only Premium&apos;s changes (the hourly job does this).
            Full check = re-send every stock level and price, e.g. after a hand
            edit in Shopify. Last sync:{" "}
            {lastSync
              ? `${nzDateTime(lastSync.startedAt)} — ${lastSync.message ?? "still running…"}`
              : "never"}
          </s-text>
        </s-stack>
      </s-section>

      {/* Filters + table */}
      <s-section heading={`Styles (${paging.total.toLocaleString("en-NZ")})`}>
        <Form method="get">
          <s-grid
            gridTemplateColumns="2fr 1fr 1fr auto"
            gap="base"
            alignItems="end"
          >
            <s-search-field
              name="q"
              label="Search"
              value={filters.q}
              placeholder="Style code or title"
            />
            <s-select name="status" label="Status" value={filters.status}>
              {STATUS_FILTERS.map(([value, label]) => (
                <s-option key={value} value={value}>
                  {label}
                </s-option>
              ))}
            </s-select>
            <s-select name="sort" label="Order" value={filters.sort}>
              {Object.entries(SORTS).map(([value, [label]]) => (
                <s-option key={value} value={value}>
                  {label}
                </s-option>
              ))}
            </s-select>
            <s-button type="submit">Apply filters</s-button>
          </s-grid>
        </Form>

        {rows.length === 0 ? (
          <s-box paddingBlock="large">
            <s-paragraph color="subdued">
              {allCount === 0
                ? "No styles yet. Upload a sheet of Premium style codes to start."
                : "No styles match these filters."}
            </s-paragraph>
          </s-box>
        ) : (
          <Form method="post" ref={bulkForm}>
            <input
              type="hidden"
              name="intent"
              ref={bulkIntent}
              defaultValue=""
            />
            <s-box paddingBlock="base">
              <s-stack direction="inline" gap="small-200" alignItems="center">
                <s-text color="subdued">Ticked styles:</s-text>
                <s-button
                  disabled={busy}
                  loading={working === "fetchSelected"}
                  onClick={() => submitBulk("fetchSelected")}
                >
                  Fetch selected
                </s-button>
                <s-button
                  disabled={busy}
                  loading={working === "importSelected"}
                  onClick={() => submitBulk("importSelected")}
                >
                  Import selected
                </s-button>
              </s-stack>
            </s-box>
            <s-table>
              <s-table-header-row>
                <s-table-header>Select</s-table-header>
                <s-table-header listSlot="primary">Product</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header format="currency">
                  Price (ex GST)
                </s-table-header>
                <s-table-header format="numeric">Stock</s-table-header>
                <s-table-header>Updated</s-table-header>
                <s-table-header>Shopify</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {rows.map((r) => {
                  const badge = STATUS_BADGE[r.status] ?? {
                    label: r.status,
                    tone: "neutral",
                  };
                  return (
                    <s-table-row key={r.style}>
                      <s-table-cell>
                        <s-checkbox
                          name="styles"
                          value={r.style}
                          accessibilityLabel={`Select ${r.style}`}
                        />
                      </s-table-cell>
                      <s-table-cell>
                        <s-stack
                          direction="inline"
                          gap="base"
                          alignItems="center"
                        >
                          <s-thumbnail
                            src={r.photo ?? undefined}
                            alt={r.title ?? r.style}
                            size="small"
                          />
                          <s-stack gap="small-300">
                            <s-text type="strong">{r.title ?? r.style}</s-text>
                            <s-text color="subdued">
                              {r.style} · {r.variants} variants
                              {r.discontinued
                                ? ` (${r.discontinued} discontinued)`
                                : ""}
                            </s-text>
                            {r.problem ? (
                              <s-text tone="critical">{r.problem}</s-text>
                            ) : null}
                          </s-stack>
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>
                        <s-badge tone={badge.tone}>{badge.label}</s-badge>
                      </s-table-cell>
                      <s-table-cell>
                        {r.priceFrom == null
                          ? "—"
                          : r.priceFrom === r.priceTo
                            ? money(r.priceFrom)
                            : `${money(r.priceFrom)} – ${money(r.priceTo)}`}
                      </s-table-cell>
                      <s-table-cell>
                        {r.variants ? r.stock.toLocaleString("en-NZ") : "—"}
                      </s-table-cell>
                      <s-table-cell>{nzDateTime(r.updatedAt)}</s-table-cell>
                      <s-table-cell>
                        {r.shopifyProductId ? (
                          <s-link
                            href={adminProductUrl(r.shopifyProductId)}
                            target="_top"
                          >
                            Open
                          </s-link>
                        ) : (
                          "—"
                        )}
                      </s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
          </Form>
        )}

        <s-box paddingBlockStart="base">
          <s-stack
            direction="inline"
            justifyContent="space-between"
            alignItems="center"
          >
            <s-text color="subdued">
              {paging.total.toLocaleString("en-NZ")} results
            </s-text>
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-button
                disabled={paging.page <= 1}
                href={pageLink(paging.page - 1)}
              >
                Previous
              </s-button>
              <s-text>
                Page {paging.page} of {paging.pages}
              </s-text>
              <s-button
                disabled={paging.page >= paging.pages}
                href={pageLink(paging.page + 1)}
              >
                Next
              </s-button>
            </s-stack>
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}
