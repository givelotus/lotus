import assert from "node:assert/strict";
import test from "node:test";
import {
  CHAR_CLASS_DIGIT,
  CHAR_CLASS_LOWER,
  CHAR_CLASS_SPECIAL,
  CHAR_CLASS_UPPER,
  PASSPHRASE_WORDLIST,
  deriveSitePassword,
  parseApplePasswordRules,
} from "../src/index.ts";

const SEED_A = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const SEED_B = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

function containsAny(str: string, charset: string): boolean {
  for (const ch of str) {
    if (charset.includes(ch)) return true;
  }
  return false;
}

function maxRun(str: string): number {
  let best = 0;
  let cur = 0;
  let prev = "";
  for (const ch of str) {
    if (ch === prev) {
      cur += 1;
    } else {
      cur = 1;
      prev = ch;
    }
    if (cur > best) best = cur;
  }
  return best;
}

test("deriveSitePassword is deterministic and domain/origin/username/counter separated", async () => {
  const p1 = await deriveSitePassword(SEED_A, {
    origin: "https://GitHub.com/login",
    username: "alice@example.com",
    counter: 1,
  });
  const p2 = await deriveSitePassword(SEED_A, {
    origin: "github.com",
    username: "  alice@example.com  ",
    counter: 1,
  });
  assert.equal(p1, p2);
  assert.equal(p1.length, 20);
  assert.ok(containsAny(p1, CHAR_CLASS_UPPER));
  assert.ok(containsAny(p1, CHAR_CLASS_LOWER));
  assert.ok(containsAny(p1, CHAR_CLASS_DIGIT));
  assert.ok(containsAny(p1, CHAR_CLASS_SPECIAL));

  const diffCounter = await deriveSitePassword(SEED_A, {
    origin: "github.com",
    username: "alice@example.com",
    counter: 2,
  });
  const diffUser = await deriveSitePassword(SEED_A, {
    origin: "github.com",
    username: "bob@example.com",
    counter: 1,
  });
  const diffOrigin = await deriveSitePassword(SEED_A, {
    origin: "gitlab.com",
    username: "alice@example.com",
    counter: 1,
  });
  const diffSeed = await deriveSitePassword(SEED_B, {
    origin: "github.com",
    username: "alice@example.com",
    counter: 1,
  });

  assert.notEqual(p1, diffCounter);
  assert.notEqual(p1, diffUser);
  assert.notEqual(p1, diffOrigin);
  assert.notEqual(p1, diffSeed);
});

test("deriveSitePassword satisfies strict Apple rules, disallowed chars, and maxConsecutive", async () => {
  const rules = {
    ...parseApplePasswordRules(
      "minlength: 12; maxlength: 14; required: upper; required: lower; required: digit; required: [-_!@#]; allowed: upper, lower, digit, [-_!@#]; max-consecutive: 1;"
    ),
    disallowed: "0O1lI",
  };

  for (let counter = 1; counter <= 20; counter++) {
    const pw = await deriveSitePassword(SEED_A, {
      origin: "bank.example",
      username: "alice",
      counter,
      rules,
    });
    assert.equal(pw.length, 14);
    assert.ok(containsAny(pw, CHAR_CLASS_UPPER));
    assert.ok(containsAny(pw, CHAR_CLASS_LOWER));
    assert.ok(containsAny(pw, CHAR_CLASS_DIGIT));
    assert.ok(containsAny(pw, "-_!@#"));
    assert.equal(containsAny(pw, "0O1lI"), false);
    assert.ok(maxRun(pw) <= 1, `expected maxConsecutive <= 1, got ${pw}`);
  }
});

test("deriveSitePassword supports deterministic passphrase mode", async () => {
  assert.equal(PASSPHRASE_WORDLIST.length, 256);
  const wordSet = new Set(PASSPHRASE_WORDLIST);

  const phrase1 = await deriveSitePassword(SEED_A, {
    origin: "vault.example",
    username: "alice",
    counter: 1,
    rules: {
      mode: "passphrase",
      wordCount: 6,
      separator: ".",
      capitalize: true,
      includeDigit: true,
    },
  });
  const phrase2 = await deriveSitePassword(SEED_A, {
    origin: "vault.example",
    username: "alice",
    counter: 1,
    rules: {
      mode: "passphrase",
      wordCount: 6,
      separator: ".",
      capitalize: true,
      includeDigit: true,
    },
  });

  assert.equal(phrase1, phrase2);
  const parts = phrase1.split(".");
  assert.equal(parts.length, 6);
  assert.ok(/\d/.test(phrase1), "expected at least one digit when includeDigit is true");
  for (const part of parts) {
    assert.ok(/^[A-Z]/.test(part), `expected capitalized word: ${part}`);
    const base = part.replace(/\d$/, "").toLowerCase();
    assert.ok(wordSet.has(base), `expected word from wordlist, got ${base}`);
  }
});

test("deriveSitePassword validates seed length, counter, and impossible rules", async () => {
  await assert.rejects(
    () => deriveSitePassword(new Uint8Array(8), { origin: "example.com", username: "a" }),
    /at least 16 bytes/
  );
  await assert.rejects(
    () => deriveSitePassword(SEED_A, { origin: "example.com", username: "a", counter: 0 }),
    /positive 32-bit integer/
  );
  await assert.rejects(
    () =>
      deriveSitePassword(SEED_A, {
        origin: "example.com",
        username: "a",
        rules: { allowed: ["[a]"], disallowed: "a" },
      }),
    /zero allowed characters/
  );
  await assert.rejects(
    () =>
      deriveSitePassword(SEED_A, {
        origin: "example.com",
        username: "a",
        rules: { length: 4, allowed: ["[a]"], maxConsecutive: 1 },
      }),
    /maxConsecutive/
  );
});
