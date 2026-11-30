// Runs at the end of `npm run build:hostinger`.
//
// Hostinger only copies some files to the live server (the `build` folder, node_modules,
// package.json and server.mjs). It left out `prisma/`, so `prisma migrate deploy` at start-up
// could not find the schema (30 Nov 2026). We copy the production schema and its migrations
// INTO the build folder, which is always deployed:
//   prisma/production/  →  build/prisma-production/
// server.mjs looks for the schema in both places.
import { cpSync, existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const from = path.resolve("prisma/production");
const to = path.resolve("build/prisma-production");

if (!existsSync(path.join(from, "schema.prisma"))) {
  console.error(`[copy-production-prisma] ${from}/schema.prisma not found`);
  process.exit(1);
}
cpSync(from, to, { recursive: true });
console.log(`[copy-production-prisma] copied prisma/production → build/prisma-production`);
