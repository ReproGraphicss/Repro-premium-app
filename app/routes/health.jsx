// GET /health — "is the app alive?" Open it after every deploy (like the Trends app's /health).
// Also checks that the database answers, so one address tells you whether the app AND
// MySQL work. Public on purpose, so it shows no data and no error details.
import prisma from "../db.server";

export const loader = async () => {
  let database = "ok";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    database = "error";
    console.error("[health] database check failed:", error?.message); // details only in the server log
  }
  const ok = database === "ok";
  return Response.json(
    { ok, service: "repro-premium-app", database },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
};
