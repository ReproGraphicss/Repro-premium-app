// F6: saves a run's per-item list (PremiumSyncLog.details). Never makes a run fail: if the
// list can't be saved (e.g. the Prisma client was generated before the column existed),
// the run itself is still logged and only the "View items" list is missing.
import prisma from "../db.server";
import { encodeDetails } from "./premium-activity.js";

export async function saveLogDetails(logId, items) {
  if (!logId || !items?.length) return;
  try {
    await prisma.premiumSyncLog.update({
      where: { id: logId },
      data: { details: encodeDetails(items) },
    });
  } catch (error) {
    console.warn(
      `Activity details not saved: ${String(error.message).split("\n").find(Boolean)}`,
    );
  }
}
