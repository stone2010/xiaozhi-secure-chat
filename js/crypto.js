/**
 * End-to-End Encryption Module (Web Crypto API)
 * Algorithm: PBKDF2-SHA256 (100,000 iterations) -> AES-256-GCM
 * Zero external dependencies; works natively on HTTPS / GitHub Pages.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes) {
  let binary = "";
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Derive an AES-256-GCM CryptoKey from a shared room passphrase + room ID salt.
 */
export async function deriveRoomKey(passphrase, roomId = "main-room") {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  const salt = encoder.encode(`xiaozhi-link::v1::${roomId}`);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: 100000,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

/**
 * Compute a short human-readable SHA-256 fingerprint for verifying matching keys.
 */
export async function getKeyFingerprint(passphrase, roomId = "main-room") {
  const data = encoder.encode(`fp::${roomId}::${passphrase}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(hash))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return hex.match(/.{1,4}/g).join("-");
}

/**
 * Encrypt any JSON-serializable payload.
 * Returns { iv, ciphertext, alg }.
 */
export async function encryptPayload(key, payloadObj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(payloadObj));
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plaintext
  );
  return {
    alg: "AES-256-GCM",
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

/**
 * Decrypt an encrypted envelope produced by encryptPayload.
 */
export async function decryptPayload(key, ivB64, ciphertextB64) {
  const iv = base64ToBytes(ivB64);
  const cipherBytes = base64ToBytes(ciphertextB64);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    cipherBytes
  );
  return JSON.parse(decoder.decode(plainBuffer));
}

/**
 * Generate a strong random passphrase suitable for sharing between 3 parties.
 */
export function generatePassphrase(length = 20) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
  const values = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(values, (v) => chars[v % chars.length]).join("");
}
