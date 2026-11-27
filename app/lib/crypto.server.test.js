// Run with:  node --test app/lib/crypto.server.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";
import { encryptSecret, decryptSecret } from "./crypto.server.js";

const KEY = randomBytes(32).toString("base64");
const OTHER_KEY = randomBytes(32).toString("base64");

test("encrypt then decrypt gives the original back", () => {
  const stored = encryptSecret("my-test-token-123", KEY);
  assert.equal(decryptSecret(stored, KEY), "my-test-token-123");
});

test("stored text does not contain the secret, and differs each time", () => {
  const a = encryptSecret("my-test-token-123", KEY);
  const b = encryptSecret("my-test-token-123", KEY);
  assert.ok(!a.includes("my-test-token-123"));
  assert.notEqual(a, b);
  assert.ok(a.startsWith("v1:"));
});

test("the wrong key can't decrypt it", () => {
  const stored = encryptSecret("my-test-token-123", KEY);
  assert.throws(() => decryptSecret(stored, OTHER_KEY), /Could not decrypt/);
});

test("a changed (tampered) value is rejected", () => {
  const [v, iv, tag, data] = encryptSecret("my-test-token-123", KEY).split(":");
  const flipped = Buffer.from(data, "base64");
  flipped[0] ^= 1;
  assert.throws(() => decryptSecret([v, iv, tag, flipped.toString("base64")].join(":"), KEY), /Could not decrypt/);
});

test("missing or bad key and empty input give clear errors", () => {
  assert.throws(() => encryptSecret("x", ""), /ENCRYPTION_KEY is missing/);
  assert.throws(() => encryptSecret("x", Buffer.from("short").toString("base64")), /32 bytes/);
  assert.throws(() => encryptSecret("", KEY), /Nothing to encrypt/);
  assert.throws(() => decryptSecret("not-encrypted", KEY), /format/);
});

test("error messages never contain the secret", () => {
  const stored = encryptSecret("super-secret-value", KEY);
  try {
    decryptSecret(stored, OTHER_KEY);
  } catch (error) {
    assert.ok(!error.message.includes("super-secret-value"));
  }
});
