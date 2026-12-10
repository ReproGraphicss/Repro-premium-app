// Small display helpers shared by the admin pages. Pure functions (safe in the browser).
import { cleanPhotoUrls } from "./premium-photos.js";

// Dates in New Zealand time, so the server and the browser always print the same text.
export function nzDateTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-NZ", {
    timeZone: "Pacific/Auckland",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

// "3 min", "2 h", "5 days" — how long ago, from a fixed "now" passed by the loader.
export function timeAgo(value, now) {
  if (!value) return "never";
  const minutes = Math.max(0, Math.round((new Date(now) - new Date(value)) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

// Run duration: "45 s", "3 min 12 s"
export function duration(start, end) {
  if (!start || !end) return "in progress";
  const seconds = Math.max(0, Math.round((new Date(end) - new Date(start)) / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

// A run with no finish time after this long was cut off (e.g. the server restarted mid-run)
export const STUCK_AFTER_MINUTES = 30;

// A PremiumSyncLog row → "running" | "stopped" | "needs attention" | "completed" (+ badge tone).
// Pass `now` to spot runs that never finished; without it an unfinished run is "running".
export function runState(log, now) {
  if (!log.finishedAt) {
    const minutes = now && log.startedAt ? (new Date(now) - new Date(log.startedAt)) / 60000 : 0;
    if (minutes > STUCK_AFTER_MINUTES) return { label: "stopped (never finished)", tone: "critical" };
    return { label: "running", tone: "info" };
  }
  // Every error path saves failed ≥ 1. Don't look at the message text: "0 failed" is a success.
  if (log.failed > 0) return { label: "needs attention", tone: "critical" };
  return { label: "completed", tone: "success" };
}

export const JOB_LABELS = {
  sync: "Stock & price sync",
  catalog: "Catalog: auto import + daily refresh",
  fetch: "Fetch from Premium",
  import: "Import to Shopify",
};

// Style status → badge label + tone (same words staff see everywhere)
export const STATUS_BADGE = {
  PENDING: { label: "Uploaded", tone: "neutral" },
  FETCHED: { label: "Ready to import", tone: "info" },
  IMPORTED: { label: "In Shopify", tone: "success" },
  FAILED: { label: "Failed", tone: "critical" },
  REMOVED: { label: "Deleted in Shopify", tone: "warning" },
  DISCONTINUED: { label: "Removed by Premium", tone: "warning" }, // F3: product set to Draft
};

// First photo of a saved Premium style (hero, else first colour photo), or null
export function stylePhoto(rawJson) {
  try {
    const raw = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
    return (
      cleanPhotoUrls(raw?.hero)[0] ||
      (raw?.colours ?? []).flatMap((c) => cleanPhotoUrls(c.images))[0] ||
      null
    );
  } catch {
    return null;
  }
}
