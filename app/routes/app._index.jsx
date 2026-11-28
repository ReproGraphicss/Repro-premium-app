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

// Overview (Home): read-only dashboard, inspired by the Trends app's Overview.
// LOADER = GET handler: everything comes from our own database, nothing is changed.
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  const groups = await prisma.premiumStyle.groupBy({
    by: ["status"],
    where: { shop },
    _count: { _all: true },
  });
  const counts = Object.fromEntries(
    groups.map((g) => [g.status, g._count._all]),
  );
  const total = groups.reduce((n, g) => n + g._count._all, 0);
  const attention = await prisma.premiumStyle.count({
    where: {
      shop,
      OR: [
        { status: { in: ["FAILED", "REMOVED"] } },
        { lastError: { not: null } },
      ],
    },
  });
  const skuCount = await prisma.premiumVariant.count({
    where: { shop, shopifyVariantId: { not: null } },
  });

  const settings = await prisma.premiumSettings.findUnique({ where: { shop } });
  let tokenSource;
  try {
    tokenSource = resolvePremiumToken(settings).source; // "settings" | "env" | "none"
  } catch {
    tokenSource = "error"; // saved token can't be read
  }

  const runs = await prisma.premiumSyncLog.findMany({
    where: { shop },
    orderBy: { startedAt: "desc" },
    take: 6,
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
  });
  const lastSync = await prisma.premiumWatermark.findFirst({
    where: { shop, feed: "stock" },
    select: { lastSuccessAt: true, lastError: true },
  });

  const recent = await prisma.premiumStyle.findMany({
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
  });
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
  none: { label: "No Premium token", tone: "critical" },
  error: { label: "Token can't be read", tone: "critical" },
};

export default function Overview() {
  const d = useLoaderData();
  const token = TOKEN_BADGE[d.tokenSource];
  const imported = d.counts.IMPORTED ?? 0;
  const syncedPct = d.total ? Math.round((imported / d.total) * 100) : 0;
  const lastRun = d.runs.find((r) => r.job === "sync");
  const syncOk = d.lastSync?.lastSuccessAt && !d.lastSync?.lastError;

  return (
    <s-page heading="Overview" inlineSize="large">
      <s-button slot="primary-action" variant="primary" href="/app/upload">
        Manage styles
      </s-button>

      {/* Header card, like the Trends app's "Supplier-to-Shopify overview" */}
      <s-section>
        <s-stack
          direction="inline"
          justifyContent="space-between"
          alignItems="start"
          gap="base"
        >
          <s-stack gap="small-200">
            <s-text color="subdued" type="strong">
              PREMIUM APPAREL OPERATIONS
            </s-text>
            <s-heading fontSize="large-200">
              Supplier-to-Shopify overview
            </s-heading>
            <s-paragraph color="subdued">
              Upload style codes, fetch them from Premium, import them to
              Shopify as drafts. Stock and prices then update every hour.
            </s-paragraph>
          </s-stack>
          <s-stack gap="small-200" alignItems="end">
            <s-badge tone={token.tone}>{token.label}</s-badge>
            <s-badge>Markup {d.markup}%</s-badge>
          </s-stack>
        </s-stack>
        {d.tokenSource === "none" || d.tokenSource === "error" ? (
          <s-banner tone="critical">
            Fetch, Import and Sync are blocked until a Premium token is saved in{" "}
            <s-link href="/app/settings">Settings</s-link>.
          </s-banner>
        ) : null}
      </s-section>

      {/* Four number cards */}
      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))"
        gap="base"
      >
        {[
          {
            label: "Premium styles",
            value: d.total,
            caption: "From all uploaded sheets",
          },
          {
            label: "Ready to import",
            value: d.counts.FETCHED ?? 0,
            caption: `${d.counts.PENDING ?? 0} still to fetch`,
          },
          {
            label: "In Shopify",
            value: imported,
            caption: `${d.skuCount.toLocaleString("en-NZ")} SKUs kept up to date`,
          },
          {
            label: "Needs attention",
            value: d.attention,
            caption: "Failed, deleted or with a problem",
            tone: d.attention ? "critical" : "success",
          },
        ].map((card) => (
          <s-box
            key={card.label}
            padding="base"
            background="base"
            border="base"
            borderRadius="base"
          >
            <s-stack gap="small-200">
              <s-stack
                direction="inline"
                justifyContent="space-between"
                alignItems="center"
              >
                <s-text color="subdued">{card.label}</s-text>
                {card.tone ? (
                  <s-badge tone={card.tone}>
                    {card.tone === "critical" ? "Check" : "OK"}
                  </s-badge>
                ) : null}
              </s-stack>
              <s-heading fontSize="large-300">
                {card.value.toLocaleString("en-NZ")}
              </s-heading>
              <s-text color="subdued">{card.caption}</s-text>
            </s-stack>
          </s-box>
        ))}
      </s-grid>

      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(320px, 1fr))"
        gap="base"
        paddingBlockStart="base"
      >
        {/* Status breakdown */}
        <s-section>
          <s-stack
            direction="inline"
            justifyContent="space-between"
            alignItems="center"
            gap="base"
          >
            <s-heading>Style status</s-heading>
            <s-badge tone={syncedPct === 100 ? "success" : "info"}>
              {syncedPct}% in Shopify
            </s-badge>
          </s-stack>
          <s-stack gap="base">
            {Object.entries(STATUS_BADGE).map(([status, badge]) => {
              const n = d.counts[status] ?? 0;
              return (
                <s-stack key={status} gap="small-300">
                  <s-stack direction="inline" justifyContent="space-between">
                    <s-text>{badge.label}</s-text>
                    <s-text type="strong">{n}</s-text>
                  </s-stack>
                  <s-progress
                    value={n}
                    max={Math.max(d.total, 1)}
                    tone={badge.tone === "critical" ? "critical" : undefined}
                    accessibilityLabel={`${badge.label}: ${n}`}
                  />
                </s-stack>
              );
            })}
          </s-stack>
        </s-section>

        {/* Sync health + latest runs */}
        <s-section>
          <s-stack
            direction="inline"
            justifyContent="space-between"
            alignItems="center"
            gap="base"
          >
            <s-heading>Stock & price sync</s-heading>
            <s-button href="/app/activity">View activity</s-button>
          </s-stack>
          <s-stack direction="inline" gap="small-200">
            <s-badge
              tone={syncOk ? "success" : lastRun ? "critical" : "neutral"}
            >
              {syncOk ? "Healthy" : lastRun ? "Check" : "Not run yet"}
            </s-badge>
          </s-stack>
          <s-paragraph>
            Runs every hour. Last successful sync:{" "}
            <s-text type="strong">
              {d.lastSync?.lastSuccessAt
                ? timeAgo(d.lastSync.lastSuccessAt, d.now)
                : "never"}
            </s-text>
            {d.lastSync?.lastSuccessAt
              ? ` (${nzDateTime(d.lastSync.lastSuccessAt)})`
              : ""}
            .
          </s-paragraph>
          {d.lastSync?.lastError ? (
            <s-banner tone="critical">
              Last error: {d.lastSync.lastError}
            </s-banner>
          ) : null}
          <s-stack gap="small">
            {d.runs.length === 0 ? (
              <s-text color="subdued">No runs yet.</s-text>
            ) : null}
            {d.runs.map((r) => {
              const state = runState(r, d.now);
              return (
                <s-box
                  key={r.id}
                  paddingBlock="small-200"
                  borderStyle="none none solid none"
                  borderWidth="base"
                  borderColor="base"
                >
                  <s-stack
                    direction="inline"
                    justifyContent="space-between"
                    alignItems="center"
                    gap="base"
                  >
                    <s-stack gap="small-300">
                      <s-text type="strong">
                        {JOB_LABELS[r.job] ?? r.job}
                      </s-text>
                      <s-text color="subdued">
                        {nzDateTime(r.startedAt)} · {r.checked} checked ·{" "}
                        {r.updated} updated · {r.failed} failed
                      </s-text>
                    </s-stack>
                    <s-badge tone={state.tone}>{state.label}</s-badge>
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        </s-section>
      </s-grid>

      {/* Recently updated styles */}
      <s-section>
        <s-stack
          direction="inline"
          justifyContent="space-between"
          alignItems="center"
          gap="base"
        >
          <s-heading>Recently updated styles</s-heading>
          <s-button href="/app/upload">View all</s-button>
        </s-stack>
        {d.recent.length === 0 ? (
          <s-paragraph color="subdued">
            Nothing yet. Start on{" "}
            <s-link href="/app/upload">Premium styles</s-link> by uploading a
            sheet of style codes.
          </s-paragraph>
        ) : (
          <s-stack gap="small">
            {d.recent.map((r) => {
              const badge = STATUS_BADGE[r.status] ?? {
                label: r.status,
                tone: "neutral",
              };
              return (
                <s-box
                  key={r.style}
                  paddingBlock="small-200"
                  borderStyle="none none solid none"
                  borderWidth="base"
                  borderColor="base"
                >
                  <s-stack
                    direction="inline"
                    justifyContent="space-between"
                    alignItems="center"
                    gap="base"
                  >
                    <s-stack direction="inline" alignItems="center" gap="base">
                      <s-thumbnail
                        src={r.photo ?? undefined}
                        alt={r.title ?? r.style}
                        size="small"
                      />
                      <s-stack gap="small-300">
                        <s-text type="strong">{r.title ?? r.style}</s-text>
                        <s-text color="subdued">
                          {r.style} · {r.variants} variants ·{" "}
                          {nzDateTime(r.updatedAt)}
                        </s-text>
                        {r.problem ? (
                          <s-text tone="critical">{r.problem}</s-text>
                        ) : null}
                      </s-stack>
                    </s-stack>
                    <s-badge tone={badge.tone}>{badge.label}</s-badge>
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
