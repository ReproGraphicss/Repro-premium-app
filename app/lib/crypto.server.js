// Encrypts secrets (the Premium token) before they are saved in the database,
// and decrypts them when the app needs to use them.
//
// AES-256-GCM: a standard, built-in Node algorithm. GCM also detects tampering:
// if the stored text was changed, or the wrong key is used, decrypting throws.
//
// The key lives only in .env as ENCRYPTION_KEY (32 random bytes, base64).
// If the key is lost, saved secrets can't be decrypted: staff just enter the token again.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1"; // lets us change the format later without breaking old values

function getKey(keyBase64 = process.env.ENCRYPTION_KEY) {
  if (!keyBase64) {
    throw new Error("ENCRYPTION_KEY is missing from .env, so secrets can't be saved or read");
  }
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  }
  return key;
}

// "my-token" → "v1:<iv>:<tag>:<ciphertext>" (all base64). A new random IV every time,
// so encrypting the same token twice gives different text.
export function encryptSecret(plainText, keyBase64) {
  if (typeof plainText !== "string" || plainText === "") {
    throw new Error("Nothing to encrypt");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(keyBase64), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(":");
}

// Reverse of encryptSecret. Throws a clear error (without the secret) if anything is wrong.
export function decryptSecret(stored, keyBase64) {
  const parts = String(stored ?? "").split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Saved secret is not in a format this app understands");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  try {
    const decipher = createDecipheriv("aes-256-gcm", getKey(keyBase64), Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
  } catch (error) {
    if (error.message.startsWith("ENCRYPTION_KEY")) throw error;
    throw new Error("Could not decrypt the saved secret (wrong ENCRYPTION_KEY or damaged value). Enter it again in Settings.");
  }
}
