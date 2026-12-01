import { Form, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { nzDateTime, timeAgo, duration, runState, JOB_LABELS } from "../lib/admin-format";

// Activity: read-only history of every job run (like the Trends app's job/activity screen).
// Only a LOADER (= GET handler). Nothing on this page changes data; the buttons are on Premium styles.

const PAGE_SIZE = 25;
const JOBS = [
  { job: "sync", schedule: "Every 15 minutes, automatic", help: "Stock and prices of products already in Shopify." },
  {
    job: "catalog",
    schedule: "Every 30 minutes, automatic",
    help: "Fetches and imports newly uploaded styles by itself, and refreshes each product about once a day (like Trends).",
  },
  { job: "fetch", schedule: "When staff click Fetch", help: "Reads styles from Premium (read-only) into the app." },
  { job: "import", schedule: "When staff click Import", help: "Creates or updates products in Shopify." },
];
const JOB_FILTERS = [["ALL", "All jobs"], ...JOBS.map((j) => [j.job, JOB_LABELS[j.job]])];
const STATE_FILTERS = [
  ["ALL", "All results"],
  ["ATTENTION", "Needs attention"],
  ["COMPLETED", "Completed"],
  ["UNFINISHED", "Running or stopped"],
];
// Same rule as runState(): every error path saves failed ≥ 1
const STATE_WHERE = {
  ATTENTION: { finishedAt: { not: null }, failed: { gt: 0 } },
  COMPLETED: { finishedAt: { not: null }, failed: 0 },
  UNFINISHED: { finishedAt: null },
};
const SYNC_LATE_HOURS = 1; // 15-minute job: warn when nothing succeeded for an hour

const pick = (value, list, fallback) => (list.some(([k]) => k === value) ? value : fallback);

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 50);
  const job = pick(url.searchParams.get("job"), JOB_FILTERS, "ALL");
  const state = pick(url.searchParams.get("state"), STATE_FILTERS, "ALL");
  const requestedPage = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  // ---- Run history (filtered, 25 per page) ----
  const and = [{ shop }];
  if (job !== "ALL") and.push({ job });
  if (state !== "ALL") and.push(STATE_WHERE[state]);
  if (q) and.push({ message: { contains: q } });
  const where = { AND: and };
  const total = await prisma.premiumSyncLog.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  const runs = await prisma.premiumSyncLog.findMany({
    where,
    orderBy: { startedAt: "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  // ---- One card per job: last run + last completed run ----
  const jobs = [];
  for (const j of JOBS) {
    const last = await prisma.premiumSyncLog.findFirst({ where: { shop, job: j.job }, orderBy: { startedAt: "desc" } });
    const lastOk = await prisma.premiumSyncLog.findFirst({
      where: { AND: [{ shop, job: j.job }, STATE_WHERE.COMPLETED] },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true },
    });
    const runs24h = await prisma.premiumSyncLog.count({ where: { shop, job: j.job, startedAt: { gte: dayAgo } } });
    jobs.push({ ...j, last, lastOkAt: lastOk?.startedAt ?? null, runs24h });
  }

  // ---- Last 24 hours, in numbers ----
  const recent = await prisma.premiumSyncLog.findMany({
    where: { shop, startedAt: { gte: dayAgo } },
    select: { job: true, startedAt: true, finishedAt: true, failed: true, message: true, checked: true, updated: true },
  });
  const attention24h = recent.filter((r) => runState(r, now).tone === "critical").length;
  const syncRuns = recent.filter((r) => r.job === "sync");

  // Hourly job health: is it actually running? (until hosting + cron are set up it won't be)
  const watermark = await prisma.premiumWatermark.findFirst({
    where: { shop, feed: "stock" },
    select: { lastSuccessAt: true, lastError: true },
  });
  const imported = await prisma.premiumStyle.count({ where: { shop, status: "IMPORTED" } });
  const syncLate =
    imported > 0 &&
    (!watermark?.lastSuccessAt || now - new Date(watermark.lastSuccessAt) > SYNC_LATE_HOURS * 60 * 60 * 1000);

  return {
    now: now.toISOString(),
    filters: { q, job, state },
    paging: { page, pages, total },
    runs,
    jobs,
    stats: {
      runs24h: recent.length,
      attention24h,
      skusChecked24h: syncRuns.reduce((n, r) => n + r.checked, 0),
      updated24h: syncRuns.reduce((n, r) => n + r.updated, 0),
    },
    lastSyncOkAt: watermark?.lastSuccessAt ?? null,
    lastSyncError: watermark?.lastError ?? null,
    syncLate,
  };
};

export default function Activity() {
  const { now, filters, paging, runs, jobs, stats, lastSyncOkAt, lastSyncError, syncLate } = useLoaderData();
  const pageLink = (page) => `/app/activity?${new URLSearchParams({ ...filters, page: String(page) })}`;

  return (
    <s-page heading="Activity" inlineSize="large">
      <s-button slot="primary-action" href="/app/upload">
        Go to Premium styles
      </s-button>

      {syncLate ? (
        <s-banner tone="warning" heading="The stock & price sync hasn't succeeded recently">
          Last successful sync: {lastSyncOkAt ? `${timeAgo(lastSyncOkAt, now)} (${nzDateTime(lastSyncOkAt)})` : "never"}.
          It should run every 15 minutes by itself (Hostinger cron job); check the cron job, or click Sync now on
          Premium styles.
          {lastSyncError ? ` Last error: ${lastSyncError}` : ""}
        </s-banner>
      ) : null}

      {/* Last 24 hours in numbers */}
      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))" gap="base">
        {[
          { label: "Runs (24 h)", value: stats.runs24h, caption: "Sync, fetch and import" },
          {
            label: "Need attention (24 h)",
            value: stats.attention24h,
            caption: "Failed, with errors or never finished",
            tone: stats.attention24h ? "critical" : "success",
          },
          { label: "SKUs checked (24 h)", value: stats.skusChecked24h, caption: "By stock & price syncs" },
          { label: "Changes sent (24 h)", value: stats.updated24h, caption: "Stock or price updates to Shopify" },
        ].map((card) => (
          <s-box key={card.label} padding="base" background="base" border="base" borderRadius="base">
            <s-stack gap="small-200">
              <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                <s-text color="subdued">{card.label}</s-text>
                {card.tone ? <s-badge tone={card.tone}>{card.tone === "critical" ? "Check" : "OK"}</s-badge> : null}
              </s-stack>
              <s-heading fontSize="large-300">{card.value.toLocaleString("en-NZ")}</s-heading>
              <s-text color="subdued">{card.caption}</s-text>
            </s-stack>
          </s-box>
        ))}
      </s-grid>

      {/* One card per job */}
      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(280px, 1fr))" gap="base" paddingBlockStart="base">
        {jobs.map((j) => {
          const state = j.last ? runState(j.last, now) : { label: "not run yet", tone: "neutral" };
          return (
            <s-box key={j.job} padding="base" background="base" border="base" borderRadius="base">
              <s-stack gap="small-200">
                <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                  <s-heading>{JOB_LABELS[j.job]}</s-heading>
                  <s-badge tone={state.tone}>{state.label}</s-badge>
                </s-stack>
                <s-text color="subdued">{j.help}</s-text>
                <s-text>
                  <s-text type="strong">Schedule:</s-text> {j.schedule}
                </s-text>
                <s-text>
                  <s-text type="strong">Last run:</s-text>{" "}
                  {j.last ? `${timeAgo(j.last.startedAt, now)} · ${nzDateTime(j.last.startedAt)}` : "never"}
                </s-text>
                <s-text>
                  <s-text type="strong">Last completed:</s-text> {j.lastOkAt ? timeAgo(j.lastOkAt, now) : "never"} ·{" "}
                  {j.runs24h} run{j.runs24h === 1 ? "" : "s"} in 24 h
                </s-text>
                {j.last?.message ? <s-text color="subdued">{j.last.message}</s-text> : null}
              </s-stack>
            </s-box>
          );
        })}
      </s-grid>

      {/* Run history */}
      <s-section heading={`Run history (${paging.total.toLocaleString("en-NZ")})`}>
        <Form method="get">
          <s-grid gridTemplateColumns="2fr 1fr 1fr auto" gap="base" alignItems="end">
            <s-search-field name="q" label="Search messages" value={filters.q} placeholder="e.g. failed, 101CVC, markup" />
            <s-select name="job" label="Job" value={filters.job}>
              {JOB_FILTERS.map(([value, label]) => (
                <s-option key={value} value={value}>
                  {label}
                </s-option>
              ))}
            </s-select>
            <s-select name="state" label="Result" value={filters.state}>
              {STATE_FILTERS.map(([value, label]) => (
                <s-option key={value} value={value}>
                  {label}
                </s-option>
              ))}
            </s-select>
            <s-button type="submit">Apply filters</s-button>
          </s-grid>
        </Form>

        {runs.length === 0 ? (
          <s-box paddingBlock="large">
            <s-paragraph color="subdued">
              {paging.total === 0 && filters.q === "" && filters.job === "ALL" && filters.state === "ALL"
                ? "No runs yet. They appear here after Fetch, Import or a sync."
                : "No runs match these filters."}
            </s-paragraph>
          </s-box>
        ) : (
          <s-box paddingBlockStart="base">
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Job</s-table-header>
                <s-table-header>Result</s-table-header>
                <s-table-header>Started</s-table-header>
                <s-table-header format="numeric">Checked</s-table-header>
                <s-table-header format="numeric">Updated</s-table-header>
                <s-table-header format="numeric">Failed</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {runs.map((r) => {
                  const state = runState(r, now);
                  return (
                    <s-table-row key={r.id}>
                      <s-table-cell>
                        <s-stack gap="small-300">
                          <s-text type="strong">{JOB_LABELS[r.job] ?? r.job}</s-text>
                          {r.message ? <s-text color="subdued">{r.message}</s-text> : null}
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>
                        <s-badge tone={state.tone}>{state.label}</s-badge>
                      </s-table-cell>
                      <s-table-cell>
                        <s-stack gap="small-300">
                          <s-text>{nzDateTime(r.startedAt)}</s-text>
                          <s-text color="subdued">{r.finishedAt ? `took ${duration(r.startedAt, r.finishedAt)}` : "not finished"}</s-text>
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>{r.checked.toLocaleString("en-NZ")}</s-table-cell>
                      <s-table-cell>{r.updated.toLocaleString("en-NZ")}</s-table-cell>
                      <s-table-cell>{r.failed.toLocaleString("en-NZ")}</s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
          </s-box>
        )}

        <s-box paddingBlockStart="base">
          <s-stack direction="inline" justifyContent="space-between" alignItems="center">
            <s-text color="subdued">Times are New Zealand time.</s-text>
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-button disabled={paging.page <= 1} href={pageLink(paging.page - 1)}>
                Previous
              </s-button>
              <s-text>
                Page {paging.page} of {paging.pages}
              </s-text>
              <s-button disabled={paging.page >= paging.pages} href={pageLink(paging.page + 1)}>
                Next
              </s-button>
            </s-stack>
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
