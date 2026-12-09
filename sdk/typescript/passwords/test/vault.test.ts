import assert from "node:assert/strict";
import test from "node:test";
import {
  PASSWORD_RECIPES_DOMAIN,
  decryptRecipeVault,
  deriveSitePassword,
  encryptRecipeVault,
  getDefaultSiteRules,
  rotateRecipeCounter,
  type PasswordRecipe,
} from "../src/index.ts";

const SEED_A = Uint8Array.from({ length: 32 }, (_, i) => i + 10);
const SEED_B = Uint8Array.from({ length: 32 }, (_, i) => i + 99);

test("encryptRecipeVault and decryptRecipeVault roundtrip recipes via seed-derived AES-256-GCM", async () => {
  const recipes: PasswordRecipe[] = [
    {
      origin: "https://GitHub.com/login",
      username: "alice@example.com",
      counter: 1,
      rules: getDefaultSiteRules("github.com"),
      notes: "Primary developer account",
      updatedAt: "2026-12-08T16:00:00.000Z",
    },
    {
      origin: "chase.com",
      username: "alice_bank",
      counter: 3,
      rules: getDefaultSiteRules("chase.com"),
      updatedAt: "2026-12-08T16:05:00.000Z",
    },
  ];

  const vault = await encryptRecipeVault(SEED_A, recipes);
  assert.equal(vault.version, 1);
  assert.equal(vault.domain, PASSWORD_RECIPES_DOMAIN);
  assert.equal(vault.alg, "AES-256-GCM");

  const restoredFromObj = await decryptRecipeVault(SEED_A, vault);
  const restoredFromJson = await decryptRecipeVault(SEED_A, JSON.stringify(vault));

  assert.deepEqual(restoredFromObj, restoredFromJson);
  assert.equal(restoredFromObj.length, 2);
  assert.equal(restoredFromObj[0]?.origin, "github.com");
  assert.equal(restoredFromObj[0]?.notes, "Primary developer account");
  assert.equal(restoredFromObj[1]?.counter, 3);
});

test("decryptRecipeVault rejects wrong seed, tampered ciphertext, and wrong domain", async () => {
  const recipe: PasswordRecipe = {
    origin: "example.com",
    username: "alice",
    counter: 1,
    updatedAt: "2026-12-08T16:00:00.000Z",
  };
  const vault = await encryptRecipeVault(SEED_A, [recipe]);

  await assert.rejects(() => decryptRecipeVault(SEED_B, vault));

  const tamperedCiphertext = {
    ...vault,
    ciphertext:
      (vault.ciphertext[0] === "A" ? "B" : "A") + vault.ciphertext.slice(1),
  };
  await assert.rejects(() => decryptRecipeVault(SEED_A, tamperedCiphertext));

  await assert.rejects(
    () =>
      decryptRecipeVault(SEED_A, {
        ...vault,
        domain: "wrong-domain/v1" as typeof PASSWORD_RECIPES_DOMAIN,
      }),
    /Unexpected recipe vault domain/
  );
});

test("encryptRecipeVault strictly forbids storing raw password fields", async () => {
  const badRecipe = {
    origin: "example.com",
    username: "alice",
    counter: 1,
    password: "should-never-be-stored",
    updatedAt: "2026-12-08T16:00:00.000Z",
  } as unknown as PasswordRecipe;

  await assert.rejects(
    () => encryptRecipeVault(SEED_A, [badRecipe]),
    /forbids storing raw password/
  );
});

test("rotateRecipeCounter increments counter immutably and yields a new derived password", async () => {
  const original: PasswordRecipe = {
    origin: "github.com",
    username: "alice@example.com",
    counter: 1,
    updatedAt: "2026-12-08T16:00:00.000Z",
  };
  const rotated = rotateRecipeCounter(original, "2026-12-08T17:00:00.000Z");

  assert.equal(original.counter, 1);
  assert.equal(rotated.counter, 2);
  assert.equal(rotated.updatedAt, "2026-12-08T17:00:00.000Z");

  const pw1 = await deriveSitePassword(SEED_A, original);
  const pw2 = await deriveSitePassword(SEED_A, rotated);
  assert.notEqual(pw1, pw2);
});
