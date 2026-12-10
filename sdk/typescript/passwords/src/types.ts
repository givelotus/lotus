/**
 * Shared types and constants for `@givelotus/passwords`.
 */

export const PASSWORD_DERIVATION_DOMAIN = "lotus-deterministic-password/v1";
export const PASSWORD_RECIPES_DOMAIN = "lotus-password-recipes/v1";

/** Named character classes or custom bracketed/literal character sets. */
export type PasswordCharClass =
  | "upper"
  | "lower"
  | "digit"
  | "special"
  | "ascii-printable"
  | (string & {});

export interface PasswordRules {
  /** Generation mode. Defaults to `"characters"`. */
  readonly mode?: "characters" | "passphrase";
  /** Target password length in character mode (defaults to `20`, clamped to `[minLength, maxLength]`). */
  readonly length?: number;
  /** Minimum password length in character mode. */
  readonly minLength?: number;
  /** Maximum password length in character mode. */
  readonly maxLength?: number;
  /** Character classes or custom character sets that must each appear at least once. */
  readonly required?: readonly PasswordCharClass[];
  /** Character classes or custom character sets permitted in the password. */
  readonly allowed?: readonly PasswordCharClass[];
  /** Characters explicitly forbidden from appearing in the password. */
  readonly disallowed?: string;
  /** Maximum number of identical consecutive characters allowed (e.g. `2` forbids `aaa`). */
  readonly maxConsecutive?: number;
  /** Number of words in passphrase mode. Defaults to `5`. */
  readonly wordCount?: number;
  /** Word separator in passphrase mode. Defaults to `"-"`. */
  readonly separator?: string;
  /** Capitalize the first letter of each word in passphrase mode. Defaults to `false`. */
  readonly capitalize?: boolean;
  /** Append a deterministic digit to one word in passphrase mode. Defaults to `false`. */
  readonly includeDigit?: boolean;
}

/**
 * Password recipe stored in the encrypted vault.
 * Recipes intentionally store zero passwords — only deterministic derivation inputs and rules.
 */
export interface PasswordRecipe {
  /** Normalized site origin or domain (e.g. `"github.com"`). */
  readonly origin: string;
  /** Account username or email address. */
  readonly username: string;
  /** Positive integer rotation counter (`>= 1`). Increment via `rotateRecipeCounter`. */
  readonly counter: number;
  /** Optional explicit site password rules; falls back to `getDefaultSiteRules(origin)`. */
  readonly rules?: PasswordRules;
  /** Optional user notes (never affects derived password). */
  readonly notes?: string;
  /** ISO-8601 timestamp of the last recipe update (never affects derived password). */
  readonly updatedAt: string;
}

/** Input accepted by `deriveSitePassword` (only derivation fields are required). */
export interface PasswordDerivationInput {
  readonly origin: string;
  readonly username: string;
  readonly counter?: number;
  readonly rules?: PasswordRules;
}

/** Versioned AES-256-GCM envelope storing encrypted {@link PasswordRecipe} records. */
export interface EncryptedRecipeVault {
  readonly version: 1;
  readonly domain: typeof PASSWORD_RECIPES_DOMAIN;
  readonly alg: "AES-256-GCM";
  /** Base64url-encoded 12-byte GCM nonce. */
  readonly iv: string;
  /** Base64url-encoded AES-256-GCM ciphertext + 16-byte authentication tag. */
  readonly ciphertext: string;
}
