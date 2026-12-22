// Full check and markup reprice in batches (21 Dec 2026), run by the BROWSER like Import all:
// one request per few products to app.import-one.jsx, so no request gets near Hostinger's
// 120-second limit (one big request took 4 min 17 s and the page showed "401 Unauthorized").
// Used by the styles page (Full check) and Settings (markup changed → reprice).
// MERN comparison: a plain front-end helper that calls an Express JSON route in a loop.

// Sends form fields to the JSON route and returns its answer.
export async function postJson(fields) {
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
}

/**
 * Runs a Full check (mode "full") or a markup reprice (mode "reprice") in batches.
 * @param {object} args
 * @param {"full"|"reprice"} args.mode
 * @param {(state: object) => void} args.onProgress  called with { label, total, done, ... }
 * @param {() => boolean} args.shouldStop            true → stop after the current batch
 * @param {(fields: object) => Promise<object>} [args.post]  for tests
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function runSyncBatches({ mode, onProgress, shouldStop, post = postJson }) {
  const start = await post({ intent: "syncStart", mode });
  if (!start.ok) return { ok: false, message: start.message };
  const batch = Math.max(1, Number(start.batch) || 20);
  const state = {
    label: start.label,
    total: start.styles.length,
    done: 0,
    failedProducts: 0,
    checked: 0,
    current: "",
  };
  const totals = { stockSent: 0, pricesSent: 0, stockChanged: 0, pricesChanged: 0 };
  onProgress({ ...state });
  let stopReason = "";
  for (let i = 0; i < start.styles.length; i += batch) {
    if (shouldStop()) {
      stopReason = "stopped";
      break;
    }
    const styles = start.styles.slice(i, i + batch);
    state.current = `${styles[0]}–${styles[styles.length - 1]}`;
    onProgress({ ...state });
    try {
      const one = await post({ intent: "syncBatch", mode, logId: start.logId, styles: styles.join(",") });
      if (one.stop) {
        stopReason = one.message;
        break;
      }
      if (one.ok || one.failedProducts != null) {
        // Done (some products may have failed: the server says how many)
        state.checked += one.checked || 0;
        state.failedProducts += one.failedProducts || 0;
        for (const k of Object.keys(totals)) totals[k] += one[k] || 0;
      } else state.failedProducts += styles.length;
    } catch {
      // Lost answer (e.g. the app was waking up): count these products as failed and go on
      state.failedProducts += styles.length;
    }
    state.done += styles.length;
    onProgress({ ...state });
  }
  let message;
  try {
    const fin = await post({
      intent: "syncFinish",
      mode,
      logId: start.logId,
      stopped: stopReason ? "1" : "0",
      totals: JSON.stringify({ ...totals, checked: state.checked }),
    });
    message = fin.message;
  } catch {
    message = `${state.label}: ${state.checked} SKUs checked · ${state.failedProducts} products failed`;
  }
  if (stopReason && stopReason !== "stopped") message = `${message} – stopped: ${stopReason}`;
  if (state.done < state.total)
    message += ` · ${state.total - state.done} products not done – run it again`;
  return { ok: state.failedProducts === 0 && !stopReason, message };
}
