import { useEffect } from "react";
import { createPortal } from "react-dom";
import {
  Form,
  Link,
  useLoaderData,
  useNavigate,
  useRevalidator,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import {
  nzDateTime,
  timeAgo,
  duration,
  runState,
  JOB_LABELS,
} from "../lib/admin-format";
import { ACTION_LABELS, parseDetails } from "../lib/premium-activity";

// Activity: read-only history of every job run, in the look of the Trends app's "Sync Activity"
// (job tabs, latest-run cards, run history, "View N items" pop-up per run — F6).
// Only a LOADER (= GET handler). Nothing on this page changes data.

const PAGE_SIZE = 25;
const JOBS = [
  {
    job: "sync",
    schedule: "Every 15 minutes",
    help: "Stock and prices of products already in Shopify.",
  },
  {
    job: "catalog",
    schedule: "Every 30 minutes",
    help: "Fetches and imports newly uploaded styles, and refreshes each product about once a day (like Trends).",
  },
  {
    job: "fetch",
    schedule: "When staff click Fetch",
    help: "Reads styles from Premium (read-only) into the app.",
  },
  {
    job: "import",
    schedule: "When staff click Import",
    help: "Creates or updates products in Shopify.",
  },
];
const TAB_LABELS = {
  sync: "Stock & prices",
  catalog: "Catalog",
  fetch: "Fetch",
  import: "Import",
};
const JOB_FILTERS = [
  ["ALL", "All jobs"],
  ...JOBS.map((j) => [j.job, JOB_LABELS[j.job]]),
];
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

const pick = (value, list, fallback) =>
  list.some(([k]) => k === value) ? value : fallback;

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 50);
  const job = pick(url.searchParams.get("job"), JOB_FILTERS, "ALL");
  const state = pick(url.searchParams.get("state"), STATE_FILTERS, "ALL");
  const runId = (url.searchParams.get("run") ?? "").slice(0, 40);
  const requestedPage = Math.max(
    1,
    Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1,
  );
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  // ---- Run history (filtered, 25 per page). Search: the message and the item list (SKU, style) ----
  const base = [{ shop }];
  if (job !== "ALL") base.push({ job });
  if (state !== "ALL") base.push(STATE_WHERE[state]);
  const whereFor = (withDetails) => ({
    AND: q
      ? [
          ...base,
          {
            OR: [
              { message: { contains: q } },
              ...(withDetails ? [{ details: { contains: q } }] : []),
            ],
          },
        ]
      : base,
  });
  let where = whereFor(true);
  let total;
  try {
    total = await prisma.premiumSyncLog.count({ where });
  } catch {
    // Prisma client older than the "details" column (restart the app after `prisma generate`)
    where = whereFor(false);
    total = await prisma.premiumSyncLog.count({ where });
  }
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  const found = await prisma.premiumSyncLog.findMany({
    where,
    orderBy: { startedAt: "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });
  // The item lists can be long: send only their size, and the full list of the opened run
  const runs = found.map(({ details, ...r }) => {
    const parsed = parseDetails(details);
    return {
      ...r,
      itemCount: parsed.items.length + parsed.more,
      failedItems: parsed.items.filter((i) => i.status === "failed").length,
    };
  });
  let openRun = null;
  if (runId) {
    const r = await prisma.premiumSyncLog.findFirst({
      where: { id: runId, shop },
    });
    if (r) {
      const { details, ...rest } = r;
      openRun = { ...rest, ...parseDetails(details) };
    }
  }

  // ---- One tab per job: last run + last completed run ----
  const jobs = [];
  for (const j of JOBS) {
    const last = await prisma.premiumSyncLog.findFirst({
      where: { shop, job: j.job },
      orderBy: { startedAt: "desc" },
      select: {
        startedAt: true,
        finishedAt: true,
        failed: true,
        checked: true,
        updated: true,
        message: true,
      },
    });
    const lastOk = await prisma.premiumSyncLog.findFirst({
      where: { AND: [{ shop, job: j.job }, STATE_WHERE.COMPLETED] },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true },
    });
    const runs24h = await prisma.premiumSyncLog.count({
      where: { shop, job: j.job, startedAt: { gte: dayAgo } },
    });
    jobs.push({ ...j, last, lastOkAt: lastOk?.startedAt ?? null, runs24h });
  }

  // ---- Last 24 hours, in numbers ----
  const recent = await prisma.premiumSyncLog.findMany({
    where: { shop, startedAt: { gte: dayAgo } },
    select: {
      job: true,
      startedAt: true,
      finishedAt: true,
      failed: true,
      message: true,
      checked: true,
      updated: true,
    },
  });
  const attention24h = recent.filter(
    (r) => runState(r, now).tone === "critical",
  ).length;
  const syncRuns = recent.filter((r) => r.job === "sync");

  // 15-minute job health: is it actually running?
  const watermark = await prisma.premiumWatermark.findFirst({
    where: { shop, feed: "stock" },
    select: { lastSuccessAt: true, lastError: true },
  });
  const imported = await prisma.premiumStyle.count({
    where: { shop, status: "IMPORTED" },
  });
  const syncLate =
    imported > 0 &&
    (!watermark?.lastSuccessAt ||
      now - new Date(watermark.lastSuccessAt) >
        SYNC_LATE_HOURS * 60 * 60 * 1000);

  return {
    now: now.toISOString(),
    filters: { q, job, state },
    paging: { page, pages, total },
    runs,
    openRun,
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

/* eslint-disable react/prop-types -- page-only pop-up (Trends' ProductDetailsModal pattern) */
// "View N items" pop-up: every item the run changed, like Trends' detail list
function RunItemsModal({ run, now, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (typeof document === "undefined") return null;
  const failed = run.items.filter((i) => i.status === "failed").length;
  return createPortal(
    <div
      className="pa-log-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section
        className="pa-log-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="run-items-title"
      >
        <header className="pa-log-modal__head">
          <div>
            <span>{JOB_LABELS[run.job] ?? run.job}</span>
            <h2 id="run-items-title">Affected items</h2>
            <p>
              {run.items.length + run.more} item
              {run.items.length + run.more === 1 ? "" : "s"} recorded
              {failed ? ` · ${failed} failed` : ""} ·{" "}
              {nzDateTime(run.startedAt)} ({timeAgo(run.startedAt, now)})
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close details">
            ×
          </button>
        </header>
        <div className="pa-log-modal__body">
          {run.items.length === 0 ? (
            <div className="pa-log-modal__empty">
              <strong>No items recorded for this run</strong>
              <p>
                {run.message ??
                  "Runs from before item lists were added only have a summary."}
              </p>
            </div>
          ) : null}
          {run.items.map((item, index) => (
            <article
              className="pa-log-detail-item"
              key={`${item.code}-${index}`}
            >
              <div className="pa-log-detail-item__head">
                <span
                  className={`is-${item.status === "failed" ? "failed" : "success"}`}
                >
                  {item.status === "failed" ? "failed" : "success"}
                </span>
                <div>
                  <strong>{item.title || item.code}</strong>
                  <small>
                    {item.title ? `${item.code} · ` : ""}
                    {ACTION_LABELS[item.action] ?? item.action}
                  </small>
                </div>
              </div>
              {item.from != null || item.to != null ? (
                <div className="pa-log-change-values">
                  <span>{item.from ?? "—"}</span> →{" "}
                  <strong>{item.to ?? "—"}</strong>
                </div>
              ) : null}
              {item.message ? (
                <p className="pa-log-event-meta">{item.message}</p>
              ) : null}
            </article>
          ))}
          {run.more ? (
            <p className="pa-log-event-meta">
              …and {run.more} more (only the first {run.items.length} are kept).
            </p>
          ) : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
/* eslint-enable react/prop-types */

export default function Activity() {
  const {
    now,
    filters,
    paging,
    runs,
    openRun,
    jobs,
    stats,
    lastSyncOkAt,
    lastSyncError,
    syncLate,
  } = useLoaderData();
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const link = (changes) => {
    const p = new URLSearchParams({ ...filters, page: String(paging.page) });
    for (const [k, v] of Object.entries(changes)) {
      if (v == null) p.delete(k);
      else p.set(k, String(v));
    }
    return `/app/activity?${p}`;
  };
  const selectedJob = jobs.find((j) => j.job === filters.job);
  const latest = selectedJob ? selectedJob.last : runs[0];
  const latestState = latest
    ? runState(latest, now)
    : { label: "No runs yet", tone: "neutral" };

  return (
    <s-page heading="Sync Activity" inlineSize="large">
      <div className="pa-log-page">
        <div className="pa-cron-toolbar">
          <nav className="pa-cron-tabs" aria-label="Jobs">
            <Link
              to={link({ job: "ALL", page: 1, run: null })}
              className={filters.job === "ALL" ? "is-active" : ""}
              aria-current={filters.job === "ALL" ? "page" : undefined}
            >
              <strong>All jobs</strong>
              <small>{stats.runs24h} runs in 24 h</small>
            </Link>
            {jobs.map((j) => (
              <Link
                key={j.job}
                to={link({ job: j.job, page: 1, run: null })}
                className={filters.job === j.job ? "is-active" : ""}
                aria-current={filters.job === j.job ? "page" : undefined}
                title={j.help}
              >
                <strong>{TAB_LABELS[j.job]}</strong>
                <small>{j.schedule}</small>
              </Link>
            ))}
          </nav>
          <div className="pa-log-toolbar-actions">
            <button
              type="button"
              className="pa-log-refresh"
              disabled={revalidator.state !== "idle"}
              onClick={() => revalidator.revalidate()}
            >
              {revalidator.state === "idle" ? "Refresh" : "Refreshing…"}
            </button>
          </div>
        </div>

        {syncLate ? (
          <s-banner
            tone="warning"
            heading="The stock & price sync hasn't succeeded recently"
          >
            Last successful sync:{" "}
            {lastSyncOkAt
              ? `${timeAgo(lastSyncOkAt, now)} (${nzDateTime(lastSyncOkAt)})`
              : "never"}
            . It should run every 15 minutes by itself (Hostinger cron job);
            check the cron job, or click Sync now on Premium styles.
            {lastSyncError ? ` Last error: ${lastSyncError}` : ""}
          </s-banner>
        ) : null}

        <section className="pa-log-cards">
          <article className="pa-log-card">
            <span>
              Latest run{selectedJob ? ` · ${JOB_LABELS[selectedJob.job]}` : ""}
            </span>
            <strong>{latestState.label}</strong>
            <small>
              {latest
                ? `${nzDateTime(latest.startedAt)} · ${timeAgo(latest.startedAt, now)}`
                : "Waiting for the first recorded run"}
            </small>
          </article>
          <article className="pa-log-card">
            <span>Checked</span>
            <strong>{(latest?.checked ?? 0).toLocaleString("en-NZ")}</strong>
            <small>Items checked in the latest run</small>
          </article>
          <article className="pa-log-card">
            <span>Updated</span>
            <strong>{(latest?.updated ?? 0).toLocaleString("en-NZ")}</strong>
            <small>
              {selectedJob?.job === "sync" || !selectedJob
                ? `${stats.updated24h.toLocaleString("en-NZ")} stock/price updates sent in 24 h`
                : "Completed successfully in the latest run"}
            </small>
          </article>
          <article className="pa-log-card">
            <span>Needs attention</span>
            <strong>{(latest?.failed ?? 0).toLocaleString("en-NZ")}</strong>
            <small>
              {stats.attention24h} run{stats.attention24h === 1 ? "" : "s"} with
              problems in 24 h
            </small>
          </article>
        </section>

        <section className="pa-log-panel">
          <div className="pa-log-panel__head">
            <div>
              <h3>Run history</h3>
              <p>
                {paging.total.toLocaleString("en-NZ")} recorded run
                {paging.total === 1 ? "" : "s"}.
                {selectedJob ? ` ${selectedJob.help}` : ""} Times are New
                Zealand time.
              </p>
            </div>
          </div>
          <Form method="get" className="pa-log-filters">
            <input type="hidden" name="job" value={filters.job} />
            <label className="pa-log-field pa-log-field--search">
              <span>Search</span>
              <input
                type="search"
                name="q"
                defaultValue={filters.q}
                placeholder="Style code, SKU, error or word"
              />
            </label>
            <label className="pa-log-field">
              <span>Run status</span>
              <select name="state" defaultValue={filters.state}>
                {STATE_FILTERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="pa-log-filter-button">
              Apply filters
            </button>
            {filters.q || filters.state !== "ALL" ? (
              <Link
                to={`/app/activity?job=${filters.job}`}
                className="pa-log-clear"
              >
                Clear
              </Link>
            ) : null}
          </Form>

          {runs.length ? (
            <div className="pa-log-table-wrap">
              <table className="pa-log-table">
                <thead>
                  <tr>
                    <th>Started</th>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Summary</th>
                    <th>Changes</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => {
                    const st = runState(r, now);
                    return (
                      <tr key={r.id}>
                        <td>
                          <strong>{nzDateTime(r.startedAt)}</strong>
                          <small>{timeAgo(r.startedAt, now)}</small>
                        </td>
                        <td>
                          <strong>{JOB_LABELS[r.job] ?? r.job}</strong>
                        </td>
                        <td>
                          <s-badge tone={st.tone}>{st.label}</s-badge>
                          {r.failedItems ? (
                            <button
                              type="button"
                              className="pa-log-error-button"
                              onClick={() =>
                                navigate(link({ run: r.id }), {
                                  preventScrollReset: true,
                                })
                              }
                            >
                              {r.failedItems} error
                              {r.failedItems === 1 ? "" : "s"}
                            </button>
                          ) : null}
                        </td>
                        <td>
                          <strong>
                            {r.checked.toLocaleString("en-NZ")} checked
                          </strong>
                          <small>
                            {r.updated.toLocaleString("en-NZ")} updated ·{" "}
                            {r.failed.toLocaleString("en-NZ")} failed
                          </small>
                          {r.message ? <small>{r.message}</small> : null}
                        </td>
                        <td className="pa-log-changes-cell">
                          {r.itemCount ? (
                            <button
                              type="button"
                              className="pa-log-view-button"
                              onClick={() =>
                                navigate(link({ run: r.id }), {
                                  preventScrollReset: true,
                                })
                              }
                            >
                              View {r.itemCount} item
                              {r.itemCount === 1 ? "" : "s"}
                            </button>
                          ) : (
                            <small className="pa-log-legacy">
                              {r.finishedAt
                                ? r.updated || r.failed
                                  ? "Summary only (older run)"
                                  : "Nothing needed changing"
                                : "In progress"}
                            </small>
                          )}
                        </td>
                        <td>
                          {r.finishedAt
                            ? duration(r.startedAt, r.finishedAt)
                            : "In progress"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="pa-log-empty">
              <h3>
                {paging.total ? "No runs on this page" : "No matching runs"}
              </h3>
              <p>
                {filters.q || filters.state !== "ALL" || filters.job !== "ALL"
                  ? "Try another search or filter."
                  : "Runs appear here after Fetch, Import, a sync or the catalog job."}
              </p>
            </div>
          )}

          {paging.pages > 1 ? (
            <nav className="pa-log-pagination" aria-label="Run pagination">
              <span>
                Showing {(paging.page - 1) * PAGE_SIZE + 1}–
                {Math.min(paging.page * PAGE_SIZE, paging.total)} of{" "}
                {paging.total}
              </span>
              <div>
                {paging.page > 1 ? (
                  <Link to={link({ page: paging.page - 1, run: null })}>
                    Previous
                  </Link>
                ) : (
                  <span className="is-disabled">Previous</span>
                )}
                <strong>
                  Page {paging.page} of {paging.pages}
                </strong>
                {paging.page < paging.pages ? (
                  <Link to={link({ page: paging.page + 1, run: null })}>
                    Next
                  </Link>
                ) : (
                  <span className="is-disabled">Next</span>
                )}
              </div>
            </nav>
          ) : null}
        </section>
      </div>

      {openRun ? (
        <RunItemsModal
          run={openRun}
          now={now}
          onClose={() =>
            navigate(link({ run: null }), { preventScrollReset: true })
          }
        />
      ) : null}
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
