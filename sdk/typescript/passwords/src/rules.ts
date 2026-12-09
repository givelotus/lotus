/**
 * Site password rules, Apple `password-rules.json` parser, and curated domain registry.
 */
import type { PasswordCharClass, PasswordRules } from "./types.ts";

export const CHAR_CLASS_LOWER = "abcdefghijklmnopqrstuvwxyz";
export const CHAR_CLASS_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const CHAR_CLASS_DIGIT = "0123456789";
export const CHAR_CLASS_SPECIAL = "!@#$%^&*()-_=+[]{}|;:,.<>?";
/** Apple's `ascii-printable` class (0x21..0x7e, excluding space for safe copy/paste). */
export const CHAR_CLASS_ASCII_PRINTABLE =
  CHAR_CLASS_LOWER + CHAR_CLASS_UPPER + CHAR_CLASS_DIGIT + "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

/** Strong default password rules: 20 characters with upper, lower, digit, and special. */
export const DEFAULT_PASSWORD_RULES: Readonly<PasswordRules> = Object.freeze({
  mode: "characters",
  length: 20,
  minLength: 16,
  maxLength: 64,
  required: Object.freeze(["upper", "lower", "digit", "special"]),
  allowed: Object.freeze(["upper", "lower", "digit", "special"]),
});

/**
 * Normalizes a site URL or domain into a canonical lowercase hostname/origin key
 * (e.g. `"https://Login.GitHub.com/session"` -> `"login.github.com"`, `"Example.COM."` -> `"example.com"`).
 */
export function normalizeOrigin(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Site origin must be a non-empty string");
  }
  let host = trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    const parsed = new URL(trimmed);
    host = parsed.hostname;
  } else {
    // Strip path/query/hash/port if caller passed bare host like `example.com/login`
    host = trimmed.split(/[/?#]/, 1)[0] ?? trimmed;
    if (!host.startsWith("[")) {
      const colonIdx = host.indexOf(":");
      if (colonIdx !== -1) host = host.slice(0, colonIdx);
    }
  }
  const normalized = host.replace(/\.+$/, "").toLowerCase();
  if (!normalized) {
    throw new Error("Site origin must contain a valid hostname");
  }
  return normalized;
}

/**
 * Expands a named character class (`upper`, `lower`, `digit`, `special`, `ascii-printable`,
 * `unicode`) or a bracketed custom set (`[-_!@#$]`) into its constituent characters.
 */
export function expandCharClass(spec: PasswordCharClass): string {
  const trimmed = spec.trim();
  switch (trimmed.toLowerCase()) {
    case "lower":
      return CHAR_CLASS_LOWER;
    case "upper":
      return CHAR_CLASS_UPPER;
    case "digit":
      return CHAR_CLASS_DIGIT;
    case "special":
      return CHAR_CLASS_SPECIAL;
    case "ascii-printable":
    case "unicode":
      return CHAR_CLASS_ASCII_PRINTABLE;
    default:
      break;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.length >= 2) {
    return parseBracketedChars(trimmed.slice(1, -1));
  }
  // Treat any other non-empty string as a literal character set
  return trimmed;
}

function parseBracketedChars(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      out += inner[i + 1]!;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function splitDirectives(ruleString: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inBrackets = false;
  for (let i = 0; i < ruleString.length; i++) {
    const ch = ruleString[i]!;
    if (inBrackets) {
      current += ch;
      if (ch === "\\" && i + 1 < ruleString.length) {
        current += ruleString[i + 1]!;
        i += 1;
      } else if (ch === "]") {
        inBrackets = false;
      }
    } else if (ch === "[") {
      inBrackets = true;
      current += ch;
    } else if (ch === ";") {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitClassList(value: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inBrackets = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (inBrackets) {
      current += ch;
      if (ch === "\\" && i + 1 < value.length) {
        current += value[i + 1]!;
        i += 1;
      } else if (ch === "]") {
        inBrackets = false;
      }
    } else if (ch === "[") {
      inBrackets = true;
      current += ch;
    } else if (ch === ",") {
      if (current.trim()) tokens.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) tokens.push(current.trim());
  return tokens;
}

function parsePositiveInt(raw: string, label: string): number {
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`Invalid Apple password rule ${label}: ${JSON.stringify(raw)}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid Apple password rule ${label}: must be >= 1`);
  }
  return value;
}

/**
 * Parses an Apple `password-rules.json` / HTML `passwordrules` string into {@link PasswordRules}.
 *
 * Example:
 * `"minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; required: [-_!@#$]; max-consecutive: 2;"`
 */
export function parseApplePasswordRules(ruleString: string): PasswordRules {
  if (typeof ruleString !== "string" || !ruleString.trim()) {
    throw new Error("Apple password rule string must be non-empty");
  }

  let minLength: number | undefined;
  let maxLength: number | undefined;
  let maxConsecutive: number | undefined;
  const required: PasswordCharClass[] = [];
  const allowed: PasswordCharClass[] = [];

  for (const directive of splitDirectives(ruleString)) {
    const colonIdx = directive.indexOf(":");
    if (colonIdx === -1) {
      throw new Error(`Malformed Apple password rule directive: ${JSON.stringify(directive)}`);
    }
    const key = directive.slice(0, colonIdx).trim().toLowerCase();
    const rawValue = directive.slice(colonIdx + 1).trim();

    switch (key) {
      case "minlength":
        minLength = parsePositiveInt(rawValue, "minlength");
        break;
      case "maxlength":
        maxLength = parsePositiveInt(rawValue, "maxlength");
        break;
      case "max-consecutive":
        maxConsecutive = parsePositiveInt(rawValue, "max-consecutive");
        break;
      case "required": {
        const classes = splitClassList(rawValue);
        if (classes.length === 0) {
          throw new Error("Apple password rule required directive must specify at least one class");
        }
        // Multiple classes in a single `required:` directive mean "at least one char from their union"
        if (classes.length === 1) {
          required.push(classes[0]!);
        } else {
          const union = classes.map((c) => expandCharClass(c)).join("");
          required.push(union);
        }
        break;
      }
      case "allowed": {
        const classes = splitClassList(rawValue);
        if (classes.length === 0) {
          throw new Error("Apple password rule allowed directive must specify at least one class");
        }
        allowed.push(...classes);
        break;
      }
      default:
        // Ignore unknown future directives gracefully
        break;
    }
  }

  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    throw new Error(`Invalid Apple password rules: minlength (${minLength}) > maxlength (${maxLength})`);
  }

  // If `allowed` was omitted, union default classes with any explicit `required` classes
  const effectiveAllowed: PasswordCharClass[] =
    allowed.length > 0
      ? allowed
      : required.length > 0
        ? ["upper", "lower", "digit", ...required]
        : ["upper", "lower", "digit", "special"];

  return {
    mode: "characters",
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
    ...(maxConsecutive !== undefined ? { maxConsecutive } : {}),
    ...(required.length > 0 ? { required } : {}),
    allowed: effectiveAllowed,
  };
}

/**
 * Curated registry of well-known sites with non-standard password constraints,
 * stored in standard Apple `password-rules.json` format.
 */
export const CURATED_APPLE_SITE_RULES: Readonly<Record<string, string>> = Object.freeze({
  "apple.com":
    "minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; max-consecutive: 3; allowed: ascii-printable;",
  "icloud.com":
    "minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; max-consecutive: 3; allowed: ascii-printable;",
  "chase.com":
    "minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#$%^&*()-_+=];",
  "americanexpress.com":
    "minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [%&_?#-@!];",
  "wellsfargo.com":
    "minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#$%^&*()-_+=];",
  "fidelity.com":
    "minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#$%^&*()_+-=];",
  "vanguard.com":
    "minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#$%^&*];",
  "paypal.com":
    "minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; required: [!@#$%^&*()-_=+]; allowed: upper, lower, digit, [!@#$%^&*()-_=+];",
  "microsoft.com":
    "minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;",
  "live.com":
    "minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;",
  "nintendo.com":
    "minlength: 8; maxlength: 20; required: lower; required: digit; allowed: upper, lower, digit, [-_!@#$%^&*];",
  "playstation.com":
    "minlength: 8; maxlength: 30; required: upper; required: lower; required: digit; max-consecutive: 2; allowed: upper, lower, digit, [!@#$%^&*()-_+=];",
  "sony.com":
    "minlength: 8; maxlength: 30; required: upper; required: lower; required: digit; max-consecutive: 2; allowed: upper, lower, digit, [!@#$%^&*()-_+=];",
  "steampowered.com":
    "minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; allowed: upper, lower, digit, special;",
  "github.com":
    "minlength: 15; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;",
  "reddit.com":
    "minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;",
});

/**
 * Looks up default {@link PasswordRules} for a domain (matching exact domain or parent domain
 * against {@link CURATED_APPLE_SITE_RULES}), falling back to {@link DEFAULT_PASSWORD_RULES}
 * (20 chars with upper, lower, digit, and special).
 */
export function getDefaultSiteRules(domain: string): PasswordRules {
  const normalized = normalizeOrigin(domain);
  const labels = normalized.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join(".");
    const appleRule = CURATED_APPLE_SITE_RULES[candidate];
    if (appleRule) {
      return parseApplePasswordRules(appleRule);
    }
  }
  return { ...DEFAULT_PASSWORD_RULES };
}
