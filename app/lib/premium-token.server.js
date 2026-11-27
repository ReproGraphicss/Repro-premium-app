// Decides which Premium token to use. No database or network here, so it can be tested.
//
// Order: 1. token saved in Settings (encrypted in PremiumSettings.encryptedToken)
//        2. PREMIUM_TOKEN in .env
//        3. none (Premium then returns the public RRP catalogue)
import { createHash } from "node:crypto";
import { decryptSecret } from "./crypto.server.js";

// settings = PremiumSettings row (or null). Returns { token, source }.
// source is "settings", "env" or "none" — safe to show on screen; the token is not.
export function resolvePremiumToken(settings, env = process.env, keyBase64 = undefined) {
  if (settings?.encryptedToken) {
    // If a saved token can't be decrypted we STOP (decryptSecret throws a clear message)
    // instead of silently falling back, which could switch to different prices.
    const token = decryptSecret(settings.encryptedToken, keyBase64).trim();
    if (token) return { token, source: "settings" };
  }
  const envToken = (env.PREMIUM_TOKEN || "").trim();
  if (envToken) return { token: envToken, source: "env" };
  return { token: null, source: "none" };
}

// Short fingerprint of a token, used as a cache key so we never keep the token itself
// as a key and never mix catalogues from different tokens.
export function tokenFingerprint(token) {
  if (!token) return "public";
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}
