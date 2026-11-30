// Production web server for Hostinger:  npm run start:hostinger  (= node server.mjs)
//
// Same pattern as the Trends app's server.mjs, which runs on the same Hostinger account.
// MERN comparison: this is the Express "server.js"; every request is handed to the
// React Router app that `npm run build` made in ./build.
// Local development does NOT use this file (`shopify app dev` runs its own server).
import path from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import compression from "compression";
import express from "express";
import morgan from "morgan";
import { createRequestHandler } from "@react-router/express";

const port = Number(process.env.PORT || 3000); // Hostinger sets PORT
const host = process.env.HOST;
const app = express();

// Hostinger fix (from Trends): some managed Node hosts give the app a broken "stdin".
// Loading a package that touches node:process can then crash the start with `open EEXIST`.
// This server never reads stdin, so we swap in a harmless empty stream first.
try {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin");
  if (typeof stdinDescriptor?.get === "function") {
    Object.defineProperty(process, "stdin", {
      configurable: true,
      enumerable: true,
      value: new PassThrough(),
    });
  }
} catch (error) {
  console.warn("[premium-server] Could not normalize stdin", error);
}

app.disable("x-powered-by"); // don't advertise "Express" to the world
app.use(compression()); // smaller, faster pages
// Built JS/CSS files have a hash in their name, so browsers may cache them for a year.
app.use("/assets", express.static(path.resolve("build/client/assets"), { immutable: true, maxAge: "1y" }));
app.use(express.static(path.resolve("build/client")));
app.use(express.static(path.resolve("public"), { maxAge: "1h" }));
// One short line per request in Hostinger's log: method, address, status, size, time.
// "tiny" never logs headers or bodies, so tokens and secrets never reach the log.
app.use(morgan("tiny"));

let reactRouterHandler;
let startupError;

app.all("*", (request, response, next) => {
  if (startupError) {
    response.status(503).send("Application failed to initialize");
    return;
  }
  if (!reactRouterHandler) {
    // The app is still loading (first second or two after a deploy/restart)
    response.set("Retry-After", "2").status(503).send("Application is starting");
    return;
  }
  reactRouterHandler(request, response, next);
});

const server = host ? app.listen(port, host, onListen) : app.listen(port, onListen);

function onListen() {
  console.log(`[premium-server] Listening on port ${port}`);
  initializeApplication();
}

// Load the built app AFTER the port is open, so Hostinger sees the server start quickly.
async function initializeApplication() {
  try {
    const buildUrl = pathToFileURL(path.resolve("build/server/index.js")).href;
    const build = await import(buildUrl);
    reactRouterHandler = createRequestHandler({ build, mode: process.env.NODE_ENV || "production" });
    console.log("[premium-server] React Router application initialized");
  } catch (error) {
    startupError = error;
    console.error("[premium-server] Application initialization failed", error);
  }
}

// Hostinger stops/restarts the app with these signals: close cleanly.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => server.close());
}
