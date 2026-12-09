/**
 * Deterministic site password derivation via domain-separated HKDF-SHA256
 * (`lotus-deterministic-password/v1`) and unbiased rejection sampling.
 */
import {
  DEFAULT_PASSWORD_RULES,
  expandCharClass,
  getDefaultSiteRules,
  normalizeOrigin,
} from "./rules.ts";
import {
  PASSWORD_DERIVATION_DOMAIN,
  type PasswordDerivationInput,
  type PasswordRules,
} from "./types.ts";
import { PASSPHRASE_WORDLIST } from "./wordlist.ts";

const textEncoder = new TextEncoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function encodeLengthPrefixed(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += 4 + part.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const part of parts) {
    view.setUint32(offset, part.byteLength, false);
    offset += 4;
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function uint32Be(value: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value >>> 0, false);
  return buf;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SubtleCrypto API is unavailable in this runtime");
  }
  return subtle;
}

class DeterministicByteStream {
  private readonly hmacKey: CryptoKey;
  private blockIndex = 0;
  private buffer = new Uint8Array(0);
  private offset = 0;

  constructor(hmacKey: CryptoKey) {
    this.hmacKey = hmacKey;
  }

  private async refill(): Promise<void> {
    const subtle = getSubtle();
    const block = await subtle.sign("HMAC", this.hmacKey, toArrayBuffer(uint32Be(this.blockIndex)));
    this.blockIndex += 1;
    this.buffer = new Uint8Array(block);
    this.offset = 0;
  }

  async nextByte(): Promise<number> {
    if (this.offset >= this.buffer.byteLength) {
      await this.refill();
    }
    const value = this.buffer[this.offset]!;
    this.offset += 1;
    return value;
  }

  async nextUint16(): Promise<number> {
    const hi = await this.nextByte();
    const lo = await this.nextByte();
    return (hi << 8) | lo;
  }

  /**
   * Unbiased uniform integer in `[0, max)` via rejection sampling.
   */
  async sampleIndex(max: number): Promise<number> {
    if (!Number.isSafeInteger(max) || max < 1 || max > 65536) {
      throw new Error(`Invalid rejection sampling range: ${max}`);
    }
    if (max === 1) return 0;
    if (max <= 256) {
      const limit = Math.floor(256 / max) * max;
      for (;;) {
        const value = await this.nextByte();
        if (value < limit) return value % max;
      }
    }
    const limit = Math.floor(65536 / max) * max;
    for (;;) {
      const value = await this.nextUint16();
      if (value < limit) return value % max;
    }
  }
}

function dedupeSortedChars(chars: string, disallowed: ReadonlySet<string>): string[] {
  const unique = new Set<string>();
  for (const ch of chars) {
    if (!disallowed.has(ch)) unique.add(ch);
  }
  return Array.from(unique).sort();
}

function violatesMaxConsecutive(chars: readonly string[], maxConsecutive: number): boolean {
  if (maxConsecutive < 1) return true;
  let run = 1;
  for (let i = 1; i < chars.length; i++) {
    if (chars[i] === chars[i - 1]) {
      run += 1;
      if (run > maxConsecutive) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

function resolveTargetLength(rules: PasswordRules): number {
  const minLength = rules.minLength ?? 1;
  const maxLength = rules.maxLength ?? 128;
  if (!Number.isSafeInteger(minLength) || minLength < 1) {
    throw new Error("Password rules minLength must be a positive integer");
  }
  if (!Number.isSafeInteger(maxLength) || maxLength < minLength) {
    throw new Error("Password rules maxLength must be >= minLength");
  }
  if (rules.length !== undefined) {
    if (!Number.isSafeInteger(rules.length) || rules.length < minLength || rules.length > maxLength) {
      throw new Error(
        `Password rules length (${rules.length}) must be within [${minLength}, ${maxLength}]`
      );
    }
    return rules.length;
  }
  const preferred = DEFAULT_PASSWORD_RULES.length ?? 20;
  return Math.max(minLength, Math.min(maxLength, preferred));
}

async function generateCharacterPassword(
  stream: DeterministicByteStream,
  rules: PasswordRules
): Promise<string> {
  const targetLength = resolveTargetLength(rules);
  const disallowedSet = new Set<string>(rules.disallowed ?? "");
  const allowedClasses =
    rules.allowed && rules.allowed.length > 0
      ? rules.allowed
      : (DEFAULT_PASSWORD_RULES.allowed ?? ["upper", "lower", "digit", "special"]);

  const allowedPool = dedupeSortedChars(
    allowedClasses.map((spec) => expandCharClass(spec)).join(""),
    disallowedSet
  );
  if (allowedPool.length === 0) {
    throw new Error("Password rules leave zero allowed characters after exclusions");
  }
  const allowedSet = new Set(allowedPool);

  const requiredSpecs = rules.required ?? [];
  const requiredPools: string[][] = [];
  for (const spec of requiredSpecs) {
    const pool = dedupeSortedChars(expandCharClass(spec), disallowedSet).filter((ch) =>
      allowedSet.has(ch)
    );
    if (pool.length === 0) {
      throw new Error(
        `Required password character class ${JSON.stringify(spec)} has no allowed characters`
      );
    }
    requiredPools.push(pool);
  }

  if (requiredPools.length > targetLength) {
    throw new Error(
      `Password length (${targetLength}) is smaller than required character classes (${requiredPools.length})`
    );
  }

  const maxConsecutive = rules.maxConsecutive;
  if (maxConsecutive !== undefined) {
    if (!Number.isSafeInteger(maxConsecutive) || maxConsecutive < 1) {
      throw new Error("Password rules maxConsecutive must be a positive integer");
    }
    if (allowedPool.length === 1 && targetLength > maxConsecutive) {
      throw new Error("Cannot satisfy maxConsecutive with a single allowed character");
    }
  }

  const maxAttempts = 256;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const chars: string[] = [];

    // 1. Pick one character uniformly from each required class
    for (const pool of requiredPools) {
      const idx = await stream.sampleIndex(pool.length);
      chars.push(pool[idx]!);
    }

    // 2. Fill remaining positions uniformly from the allowed pool
    while (chars.length < targetLength) {
      const idx = await stream.sampleIndex(allowedPool.length);
      chars.push(allowedPool[idx]!);
    }

    // 3. Deterministic Fisher-Yates shuffle
    for (let i = chars.length - 1; i > 0; i--) {
      const j = await stream.sampleIndex(i + 1);
      const tmp = chars[i]!;
      chars[i] = chars[j]!;
      chars[j] = tmp;
    }

    // 4. Verify maxConsecutive constraint
    if (maxConsecutive === undefined || !violatesMaxConsecutive(chars, maxConsecutive)) {
      return chars.join("");
    }
  }

  throw new Error("Failed to satisfy password constraints within deterministic retry budget");
}

async function generatePassphrase(
  stream: DeterministicByteStream,
  rules: PasswordRules
): Promise<string> {
  const wordCount = rules.wordCount ?? 5;
  if (!Number.isSafeInteger(wordCount) || wordCount < 1 || wordCount > 32) {
    throw new Error("Passphrase wordCount must be an integer between 1 and 32");
  }
  const separator = rules.separator ?? "-";
  const capitalize = rules.capitalize === true;
  const includeDigit = rules.includeDigit === true;

  const words: string[] = [];
  for (let i = 0; i < wordCount; i++) {
    const idx = await stream.sampleIndex(PASSPHRASE_WORDLIST.length);
    const raw = PASSPHRASE_WORDLIST[idx]!;
    words.push(capitalize ? raw[0]!.toUpperCase() + raw.slice(1) : raw);
  }

  if (includeDigit) {
    const wordIdx = await stream.sampleIndex(words.length);
    const digit = await stream.sampleIndex(10);
    words[wordIdx] = words[wordIdx]! + String(digit);
  }

  return words.join(separator);
}

/**
 * Derives a deterministic site password from `masterSeed` and a recipe using
 * domain-separated HKDF-SHA256 (`lotus-deterministic-password/v1`) over
 * `(origin, username, counter)` and unbiased rejection sampling.
 */
export async function deriveSitePassword(
  masterSeed: Uint8Array,
  recipe: PasswordDerivationInput
): Promise<string> {
  if (!(masterSeed instanceof Uint8Array) || masterSeed.byteLength < 16) {
    throw new Error("masterSeed must be a Uint8Array of at least 16 bytes");
  }
  const origin = normalizeOrigin(recipe.origin);
  if (typeof recipe.username !== "string") {
    throw new Error("recipe.username must be a string");
  }
  const username = recipe.username.trim();
  const counter = recipe.counter ?? 1;
  if (!Number.isSafeInteger(counter) || counter < 1 || counter > 0xffff_ffff) {
    throw new Error("recipe.counter must be a positive 32-bit integer");
  }

  const subtle = getSubtle();
  const baseKey = await subtle.importKey("raw", toArrayBuffer(masterSeed), "HKDF", false, [
    "deriveBits",
  ]);

  const salt = textEncoder.encode(PASSWORD_DERIVATION_DOMAIN);
  const info = encodeLengthPrefixed([
    textEncoder.encode(origin),
    textEncoder.encode(username),
    uint32Be(counter),
  ]);

  const siteSeedBits = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info),
    },
    baseKey,
    256
  );

  const hmacKey = await subtle.importKey(
    "raw",
    siteSeedBits,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const stream = new DeterministicByteStream(hmacKey);
  const rules = recipe.rules ?? getDefaultSiteRules(origin);
  if (rules.mode === "passphrase") {
    return generatePassphrase(stream, rules);
  }
  return generateCharacterPassword(stream, rules);
}
