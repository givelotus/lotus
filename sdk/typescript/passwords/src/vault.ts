/**
 * Seed-encrypted password recipe vault (`lotus-password-recipes/v1`, AES-256-GCM).
 *
 * Zero passwords are ever stored in the vault — only deterministic derivation recipes
 * (`{ origin, username, counter, rules, notes, updatedAt }`).
 */
import { normalizeOrigin } from "./rules.ts";
import {
  PASSWORD_RECIPES_DOMAIN,
  type EncryptedRecipeVault,
  type PasswordRecipe,
  type PasswordRules,
} from "./types.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const VAULT_HKDF_INFO = `${PASSWORD_RECIPES_DOMAIN}|aes-256-gcm`;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function getCrypto(): Crypto {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.getRandomValues !== "function") {
    throw new Error("Web Crypto API is unavailable in this runtime");
  }
  return globalThis.crypto;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(text: string): Uint8Array {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new Error("Invalid base64url encoding in encrypted recipe vault");
  }
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveVaultKey(masterSeed: Uint8Array): Promise<CryptoKey> {
  if (!(masterSeed instanceof Uint8Array) || masterSeed.byteLength < 16) {
    throw new Error("masterSeed must be a Uint8Array of at least 16 bytes");
  }
  const { subtle } = getCrypto();
  const baseKey = await subtle.importKey("raw", toArrayBuffer(masterSeed), "HKDF", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(textEncoder.encode(PASSWORD_RECIPES_DOMAIN)),
      info: toArrayBuffer(textEncoder.encode(VAULT_HKDF_INFO)),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function sanitizeRules(rules: PasswordRules | undefined): PasswordRules | undefined {
  if (rules === undefined) return undefined;
  if (typeof rules !== "object" || rules === null) {
    throw new Error("Recipe rules must be an object when provided");
  }
  const clean: Record<string, unknown> = {};
  if (rules.mode !== undefined) {
    if (rules.mode !== "characters" && rules.mode !== "passphrase") {
      throw new Error(`Invalid recipe rules mode: ${String(rules.mode)}`);
    }
    clean.mode = rules.mode;
  }
  if (rules.length !== undefined) clean.length = rules.length;
  if (rules.minLength !== undefined) clean.minLength = rules.minLength;
  if (rules.maxLength !== undefined) clean.maxLength = rules.maxLength;
  if (rules.required !== undefined) clean.required = [...rules.required];
  if (rules.allowed !== undefined) clean.allowed = [...rules.allowed];
  if (rules.disallowed !== undefined) clean.disallowed = rules.disallowed;
  if (rules.maxConsecutive !== undefined) clean.maxConsecutive = rules.maxConsecutive;
  if (rules.wordCount !== undefined) clean.wordCount = rules.wordCount;
  if (rules.separator !== undefined) clean.separator = rules.separator;
  if (rules.capitalize !== undefined) clean.capitalize = rules.capitalize;
  if (rules.includeDigit !== undefined) clean.includeDigit = rules.includeDigit;
  return clean as PasswordRules;
}

/**
 * Validates and strips a recipe down to its exact schema fields so raw passwords
 * can never leak into the encrypted recipe vault.
 */
function sanitizeRecipe(raw: unknown): PasswordRecipe {
  if (!raw || typeof raw !== "object") {
    throw new Error("Each password recipe must be an object");
  }
  const candidate = raw as Record<string, unknown>;
  if ("password" in candidate && candidate.password !== undefined) {
    throw new Error("Password recipe vault forbids storing raw password fields");
  }
  if (typeof candidate.origin !== "string" || !candidate.origin.trim()) {
    throw new Error("Recipe origin must be a non-empty string");
  }
  if (typeof candidate.username !== "string") {
    throw new Error("Recipe username must be a string");
  }
  if (
    typeof candidate.counter !== "number" ||
    !Number.isSafeInteger(candidate.counter) ||
    candidate.counter < 1 ||
    candidate.counter > 0xffff_ffff
  ) {
    throw new Error("Recipe counter must be a positive 32-bit integer");
  }
  if (typeof candidate.updatedAt !== "string" || !candidate.updatedAt.trim()) {
    throw new Error("Recipe updatedAt must be a non-empty ISO-8601 string");
  }
  if (candidate.notes !== undefined && typeof candidate.notes !== "string") {
    throw new Error("Recipe notes must be a string when provided");
  }

  const rules = sanitizeRules(candidate.rules as PasswordRules | undefined);
  return {
    origin: normalizeOrigin(candidate.origin),
    username: candidate.username.trim(),
    counter: candidate.counter,
    ...(rules !== undefined ? { rules } : {}),
    ...(candidate.notes !== undefined ? { notes: candidate.notes } : {}),
    updatedAt: candidate.updatedAt,
  };
}

/**
 * Increments a recipe's rotation counter (`counter + 1`) and updates `updatedAt`.
 */
export function rotateRecipeCounter(
  recipe: PasswordRecipe,
  updatedAt: string = new Date().toISOString()
): PasswordRecipe {
  const sanitized = sanitizeRecipe(recipe);
  if (sanitized.counter >= 0xffff_ffff) {
    throw new Error("Recipe counter cannot exceed 32-bit unsigned integer limit");
  }
  return {
    ...sanitized,
    counter: sanitized.counter + 1,
    updatedAt,
  };
}

export interface EncryptRecipeVaultOptions {
  /** Test seam: explicit 12-byte GCM IV (defaults to cryptographically random 12 bytes). */
  readonly iv?: Uint8Array;
}

/**
 * Encrypts an array of {@link PasswordRecipe} records into a versioned AES-256-GCM
 * envelope using a key derived from `masterSeed` (`lotus-password-recipes/v1`).
 */
export async function encryptRecipeVault(
  masterSeed: Uint8Array,
  recipes: readonly PasswordRecipe[],
  options: EncryptRecipeVaultOptions = {}
): Promise<EncryptedRecipeVault> {
  if (!Array.isArray(recipes)) {
    throw new Error("recipes must be an array");
  }
  const sanitized = recipes.map((r) => sanitizeRecipe(r));
  const key = await deriveVaultKey(masterSeed);
  const cryptoApi = getCrypto();

  let iv: Uint8Array;
  if (options.iv !== undefined) {
    if (!(options.iv instanceof Uint8Array) || options.iv.byteLength !== 12) {
      throw new Error("AES-256-GCM IV must be exactly 12 bytes");
    }
    iv = new Uint8Array(options.iv);
  } else {
    iv = cryptoApi.getRandomValues(new Uint8Array(12));
  }

  const plaintext = textEncoder.encode(
    JSON.stringify({
      version: 1,
      recipes: sanitized,
    })
  );
  const aad = textEncoder.encode(PASSWORD_RECIPES_DOMAIN);

  const encrypted = await cryptoApi.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(plaintext)
  );

  return {
    version: 1,
    domain: PASSWORD_RECIPES_DOMAIN,
    alg: "AES-256-GCM",
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
  };
}

/**
 * Decrypts and validates an {@link EncryptedRecipeVault} (object or JSON string)
 * using the seed-derived AES-256-GCM key.
 */
export async function decryptRecipeVault(
  masterSeed: Uint8Array,
  blob: EncryptedRecipeVault | string
): Promise<PasswordRecipe[]> {
  const envelope: unknown = typeof blob === "string" ? JSON.parse(blob) : blob;
  if (!envelope || typeof envelope !== "object") {
    throw new Error("Invalid encrypted recipe vault envelope");
  }
  const candidate = envelope as Record<string, unknown>;
  if (candidate.version !== 1) {
    throw new Error(`Unsupported recipe vault version: ${String(candidate.version)}`);
  }
  if (candidate.domain !== PASSWORD_RECIPES_DOMAIN) {
    throw new Error(`Unexpected recipe vault domain: ${String(candidate.domain)}`);
  }
  if (candidate.alg !== "AES-256-GCM") {
    throw new Error(`Unsupported recipe vault algorithm: ${String(candidate.alg)}`);
  }
  if (typeof candidate.iv !== "string" || typeof candidate.ciphertext !== "string") {
    throw new Error("Encrypted recipe vault missing iv or ciphertext");
  }

  const iv = base64UrlToBytes(candidate.iv);
  if (iv.byteLength !== 12) {
    throw new Error("Encrypted recipe vault IV must be 12 bytes");
  }
  const ciphertext = base64UrlToBytes(candidate.ciphertext);
  const key = await deriveVaultKey(masterSeed);
  const aad = textEncoder.encode(PASSWORD_RECIPES_DOMAIN);

  const decrypted = await getCrypto().subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(ciphertext)
  );

  const parsed = JSON.parse(textDecoder.decode(new Uint8Array(decrypted))) as {
    version?: unknown;
    recipes?: unknown;
  };
  if (parsed.version !== 1 || !Array.isArray(parsed.recipes)) {
    throw new Error("Decrypted recipe vault payload has invalid schema");
  }
  return parsed.recipes.map((entry) => sanitizeRecipe(entry));
}
