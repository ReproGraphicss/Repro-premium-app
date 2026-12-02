import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { resolvePremiumToken } from "../lib/premium-token.server";
import { DEFAULT_PERCENT } from "../lib/premium-pricing";
import { productTitle } from "../lib/premium-product";
import {
  nzDateTime,
  timeAgo,
  runState,
  JOB_LABELS,
  STATUS_BADGE,
  stylePhoto,
} from "../lib/admin-format";

// Overview (Home): read-only dashboard in the Trends app's Overview layout (U5a, 1 Dec 2026).
// Styles: app/styles/premium-admin.css (pa-… classes, copied from the Trends app).
// LOADER = GET handler: everything comes from our own database, nothing is changed.
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  // All independent reads at the same time: one after another they slowed the page switch
  const [groups, attention, skuCount, settings, runs, lastSync, recent] =
    await Promise.all([
      prisma.premiumStyle.groupBy({
        by: ["status"],
        where: { shop },
        _count: { _all: true },
      }),
      prisma.premiumStyle.count({
        where: {
          shop,
          OR: [
            { status: { in: ["FAILED", "REMOVED"] } },
            { lastError: { not: null } },
          ],
        },
      }),
      prisma.premiumVariant.count({
        where: { shop, shopifyVariantId: { not: null } },
      }),
      prisma.premiumSettings.findUnique({ where: { shop } }),
      // The latest 12 runs: the bar chart (oldest → newest) and the "Latest runs" list
      prisma.premiumSyncLog.findMany({
        where: { shop },
        orderBy: { startedAt: "desc" },
        take: 12,
        select: {
          id: true,
          job: true,
          startedAt: true,
          finishedAt: true,
          checked: true,
          updated: true,
          failed: true,
          message: true,
        },
      }),
      prisma.premiumWatermark.findFirst({
        where: { shop, feed: "stock" },
        select: { lastSuccessAt: true, lastError: true },
      }),
      prisma.premiumStyle.findMany({
        where: { shop, status: { not: "PENDING" } },
        orderBy: { updatedAt: "desc" },
        take: 6,
        select: {
          style: true,
          title: true,
          status: true,
          updatedAt: true,
          lastError: true,
          rawJson: true,
        },
      }),
    ]);
  const counts = Object.fromEntries(
    groups.map((g) => [g.status, g._count._all]),
  );
  const total = groups.reduce((n, g) => n + g._count._all, 0);
  let tokenSource;
  try {
    tokenSource = resolvePremiumToken(settings).source; // "settings" | "env" | "none"
  } catch {
    tokenSource = "error"; // saved token can't be read
  }
  const variantCounts = await prisma.premiumVariant.groupBy({
    by: ["style"],
    where: { shop, style: { in: recent.map((r) => r.style) } },
    _count: { _all: true },
  });
  const variantsByStyle = Object.fromEntries(
    variantCounts.map((v) => [v.style, v._count._all]),
  );

  return {
    now: new Date().toISOString(),
    total,
    counts,
    attention,
    skuCount,
    tokenSource,
    markup: settings?.pricingPercent ?? DEFAULT_PERCENT,
    lastSync,
    runs,
    recent: recent.map((r) => ({
      style: r.style,
      title: r.title ? productTitle({ style: r.style, title: r.title }) : null, // same title as in Shopify
      status: r.status,
      updatedAt: r.updatedAt,
      problem: r.lastError,
      photo: stylePhoto(r.rawJson), // rawJson itself is NOT sent to the browser
      variants: variantsByStyle[r.style] ?? 0,
    })),
  };
};

const TOKEN_BADGE = {
  settings: { label: "Premium connected", tone: "success" },
  env: { label: "Premium connected (.env)", tone: "success" },
  none: { label: "Setup required: no Premium token", tone: "critical" },
  error: { label: "Token can't be read", tone: "critical" },
};

// Style status → colour class of the bars (Trends' pending / fetched / synced / failed + ours)
const SEGMENTS = [
  ["PENDING", "pending"],
  ["FETCHED", "fetched"],
  ["IMPORTED", "synced"],
  ["FAILED", "failed"],
  ["REMOVED", "removed"],
  ["DISCONTINUED", "discontinued"],
];
const SHORT_JOB = {
  sync: "Sync",
  catalog: "Catalog",
  fetch: "Fetch",
  import: "Import",
};

export default function Overview() {
  const d = useLoaderData();
  const token = TOKEN_BADGE[d.tokenSource];
  const imported = d.counts.IMPORTED ?? 0;
  const fetched = d.counts.FETCHED ?? 0;
  const inShopifyPct = d.total ? Math.round((imported / d.total) * 100) : 0;
  const lastRun = d.runs.find((r) => r.job === "sync");
  const syncOk = d.lastSync?.lastSuccessAt && !d.lastSync?.lastError;

  // Bar chart: handled = checked − failed (green), failed (red); oldest run on the left
  const chartRuns = [...d.runs].reverse();
  const maxActivity = Math.max(
    1,
    ...chartRuns.map((r) => Math.max(r.checked, r.failed)),
  );

  const metrics = [
    {
      label: "Premium styles",
      value: d.total,
      hint: "From all uploaded sheets",
    },
    {
      label: "Ready to import",
      value: fetched,
      hint: `${d.counts.PENDING ?? 0} still to fetch`,
      tone: "info",
    },
    {
      label: "In Shopify",
      value: imported,
      hint: `${inShopifyPct}% of styles · ${d.skuCount.toLocaleString("en-NZ")} SKUs`,
      tone: "success",
    },
    {
      label: "Needs attention",
      value: d.attention,
      hint: "Failed, deleted or with a problem",
      tone: d.attention ? "critical" : "",
    },
  ];

  return (
    <s-page heading="Overview" inlineSize="large">
      <s-button slot="primary-action" variant="primary" href="/app/upload">
        Manage styles
      </s-button>

      <div className="pa-shell pa-dashboard">
        {/* Header, like Trends' "Supplier-to-Shopify overview" */}
        <section className="pa-dashboard-hero">
          <div>
            <p className="pa-eyebrow">Premium Apparel operations</p>
            <h2>Supplier-to-Shopify overview</h2>
            <p>
              Upload style codes: the app fetches them from Premium and imports
              them to Shopify by itself every 30 minutes, refreshes every
              product daily, and updates stock and prices every 15 minutes.
            </p>
          </div>
          <div className="pa-dashboard-hero__actions">
            <s-badge tone={token.tone}>{token.label}</s-badge>
            <span>Markup · {d.markup}%</span>
          </div>
        </section>

        {d.tokenSource === "none" || d.tokenSource === "error" ? (
          <s-banner tone="critical">
            Fetch, Import and Sync are blocked until a Premium token is saved in{" "}
            <s-link href="/app/settings">Settings</s-link>.
          </s-banner>
        ) : null}

        {/* Four number tiles */}
        <section className="pa-metrics">
          {metrics.map((m) => (
            <div className="pa-metric" key={m.label}>
              <div className="pa-metric__top">
                <span>{m.label}</span>
                <span
                  className={`pa-metric__dot${m.tone ? ` pa-metric__dot--${m.tone}` : ""}`}
                />
              </div>
              <strong>{Number(m.value).toLocaleString("en-NZ")}</strong>
              <small className="pa-dashboard-metric__hint">{m.hint}</small>
            </div>
          ))}
        </section>

        <section className="pa-dashboard-grid">
          {/* Style status: ring + coloured bars */}
          <div className="pa-card">
            <div className="pa-card__header">
              <div>
                <h3>Style status</h3>
                <p>Where every uploaded style is right now</p>
              </div>
              <s-badge tone={d.attention ? "warning" : "success"}>
                {d.attention ? `${d.attention} need attention` : "Healthy"}
              </s-badge>
            </div>
            <div className="pa-card__body pa-health-layout">
              <div
                className="pa-ring"
                style={{ "--dashboard-progress": `${inShopifyPct * 3.6}deg` }}
              >
                <div>
                  <strong>{inShopifyPct}%</strong>
                  <span>in Shopify</span>
                </div>
              </div>
              <div className="pa-status-chart">
                {SEGMENTS.map(([status, colour]) => {
                  const value = d.counts[status] ?? 0;
                  return (
                    <div className="pa-chart-row" key={status}>
                      <div>
                        <span
                          className={`pa-chart-dot pa-chart-dot--${colour}`}
                        />
                        {STATUS_BADGE[status].label}
                        <strong>{value}</strong>
                      </div>
                      <div className="pa-chart-track">
                        <span
                          className={`pa-chart-fill pa-chart-fill--${colour}`}
                          style={{
                            width: `${d.total ? (value / d.total) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Activity: bars of the latest 12 runs */}
          <div className="pa-card">
            <div className="pa-card__header">
              <div>
                <h3>Stock &amp; price sync</h3>
                <p className="pa-card__meta pa-sync-meta">
                  Every 15 min ·{" "}
                  <s-badge
                    tone={syncOk ? "success" : lastRun ? "critical" : "neutral"}
                  >
                    {syncOk ? "Healthy" : lastRun ? "Check" : "Not run yet"}
                  </s-badge>{" "}
                  last success{" "}
                  <strong>
                    {d.lastSync?.lastSuccessAt
                      ? timeAgo(d.lastSync.lastSuccessAt, d.now)
                      : "never"}
                  </strong>
                </p>
              </div>
              <s-button href="/app/activity">View activity</s-button>
            </div>
            {d.lastSync?.lastError ? (
              <s-banner tone="critical">
                Last error: {d.lastSync.lastError}
              </s-banner>
            ) : null}
            {chartRuns.length ? (
              <div className="pa-activity-chart">
                <div className="pa-activity-chart__plot">
                  {chartRuns.map((run) => {
                    const handled = Math.max(0, run.checked - run.failed);
                    return (
                      <div
                        className="pa-activity-bar"
                        key={run.id}
                        title={`${JOB_LABELS[run.job] ?? run.job} · ${nzDateTime(run.startedAt)}: ${run.checked} checked, ${run.updated} updated, ${run.failed} failed`}
                      >
                        <div>
                          <span
                            className="is-failed"
                            style={{
                              height: `${(run.failed / maxActivity) * 100}%`,
                            }}
                          />
                          <span
                            className="is-success"
                            style={{
                              height: `${(handled / maxActivity) * 100}%`,
                            }}
                          />
                        </div>
                        <small>{SHORT_JOB[run.job] ?? "Run"}</small>
                      </div>
                    );
                  })}
                </div>
                <div className="pa-activity-legend">
                  <span>
                    <i className="is-success" />
                    Handled
                  </span>
                  <span>
                    <i className="is-failed" />
                    Failed
                  </span>
                </div>
              </div>
            ) : (
              <div className="pa-dashboard-empty">
                <span>◇</span>
                <p>Runs appear here after the first Fetch, Import or sync.</p>
              </div>
            )}
          </div>
        </section>

        <section className="pa-dashboard-grid pa-dashboard-grid--bottom">
          {/* Recently updated styles */}
          <div className="pa-card">
            <div className="pa-card__header">
              <div>
                <h3>Recently updated styles</h3>
                <p>Latest changes across all uploaded sheets</p>
              </div>
              <s-button href="/app/upload">View all</s-button>
            </div>
            {d.recent.length ? (
              <div className="pa-dashboard-list">
                {d.recent.map((r) => {
                  const badge = STATUS_BADGE[r.status] ?? {
                    label: r.status,
                    tone: "neutral",
                  };
                  return (
                    <div className="pa-dashboard-product" key={r.style}>
                      <div className="pa-thumb">
                        {r.photo ? (
                          <img src={r.photo} alt="" />
                        ) : (
                          <span>—</span>
                        )}
                      </div>
                      <div>
                        <strong>{r.title ?? r.style}</strong>
                        <span>
                          {r.style} · {r.variants} variants ·{" "}
                          {nzDateTime(r.updatedAt)}
                        </span>
                      </div>
                      <s-badge tone={badge.tone}>{badge.label}</s-badge>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="pa-dashboard-empty">
                <span>◇</span>
                <p>Upload a sheet of Premium style codes to begin.</p>
              </div>
            )}
          </div>

          {/* Latest runs */}
          <div className="pa-card">
            <div className="pa-card__header">
              <div>
                <h3>Latest runs</h3>
                <p>Sync, fetch and import</p>
              </div>
              <s-button href="/app/activity">View all</s-button>
            </div>
            {d.runs.length ? (
              <div className="pa-dashboard-list">
                {d.runs.slice(0, 6).map((r) => {
                  const state = runState(r, d.now);
                  return (
                    <div className="pa-run-row" key={r.id}>
                      <div>
                        <strong>{JOB_LABELS[r.job] ?? r.job}</strong>
                        <span>
                          {nzDateTime(r.startedAt)} ·{" "}
                          {r.checked.toLocaleString("en-NZ")} checked
                        </span>
                      </div>
                      <div>
                        <s-badge tone={state.tone}>{state.label}</s-badge>
                        <small>
                          {r.updated} updated · {r.failed} failed
                        </small>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="pa-dashboard-empty">
                <span>◇</span>
                <p>No runs yet.</p>
              </div>
            )}
          </div>
        </section>
      </div>
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
