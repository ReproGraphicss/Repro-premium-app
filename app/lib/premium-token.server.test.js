// Run with:  node --test app/lib/premium-token.server.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encryptSecret } from "./crypto.server.js";
import { resolvePremiumToken, tokenFingerprint } from "./premium-token.server.js";

const KEY = randomBytes(32).toString("base64");
const saved = (token) => ({ encryptedToken: encryptSecret(token, KEY) });

test("the token saved in Settings wins over .env", () => {
  const result = resolvePremiumToken(saved("from-settings"), { PREMIUM_TOKEN: "from-env" }, KEY);
  assert.deepEqual(result, { token: "from-settings", source: "settings" });
});

test("falls back to .env when nothing is saved", () => {
  assert.deepEqual(resolvePremiumToken(null, { PREMIUM_TOKEN: " from-env " }, KEY), { token: "from-env", source: "env" });
  assert.deepEqual(resolvePremiumToken({ encryptedToken: null }, { PREMIUM_TOKEN: "from-env" }, KEY), {
    token: "from-env",
    source: "env",
  });
});

test("no token anywhere means public catalogue", () => {
  assert.deepEqual(resolvePremiumToken(null, { PREMIUM_TOKEN: "" }, KEY), { token: null, source: "none" });
  assert.deepEqual(resolvePremiumToken(null, {}, KEY), { token: null, source: "none" });
});

test("a saved token that can't be decrypted stops with an error (no silent fallback)", () => {
  const otherKey = randomBytes(32).toString("base64");
  assert.throws(
    () => resolvePremiumToken(saved("from-settings"), { PREMIUM_TOKEN: "from-env" }, otherKey),
    /Could not decrypt/,
  );
});

test("fingerprints: stable, different per token, never the token itself", () => {
  assert.equal(tokenFingerprint(null), "public");
  assert.equal(tokenFingerprint("abc"), tokenFingerprint("abc"));
  assert.notEqual(tokenFingerprint("abc"), tokenFingerprint("abd"));
  assert.ok(!tokenFingerprint("my-secret-token").includes("my-secret-token"));
  assert.equal(tokenFingerprint("abc").length, 16);
});
