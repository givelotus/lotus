import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPasswordRecipe,
  derivePasswordForRecipe,
  describeSiteRules,
  filterPasswordRecipes,
  loadEncryptedRecipeVault,
  loadPasswordRecipes,
  passwordRecipesStorageKey,
  removePasswordRecipe,
  rotatePasswordRecipeInList,
  savePasswordRecipes,
  upsertPasswordRecipe,
} from '../src/password-vault.js';
import { backAriaLabelForScreen, backTargetForScreen, isMoreTabScreen } from '../src/wallet-nav.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('password recipe creation auto-populates site defaults, supports custom overrides, and derives deterministically', async () => {
  const seed = new Uint8Array(32).map((_, i) => (i * 11 + 3) & 0xff);
  const info = describeSiteRules('https://github.com/login');
  assert.equal(info?.origin, 'github.com');

  const recipe = createPasswordRecipe({
    origin: 'https://github.com/login',
    username: 'alice@lotus.net',
    length: 24,
    disallowed: '"\'\\',
    notes: 'Primary dev account',
  });
  assert.equal(recipe.origin, 'github.com');
  assert.equal(recipe.counter, 1);
  assert.equal(recipe.rules.length, 24);
  assert.equal(recipe.rules.disallowed, '"\'\\');

  const pw1 = await derivePasswordForRecipe(seed, recipe);
  const pw2 = await derivePasswordForRecipe(seed, recipe);
  assert.equal(pw1, pw2);
  assert.equal(pw1.length, 24);
  assert.equal(/["'\\]/.test(pw1), false);

  // Rotating counter (+1) deterministically produces a new password
  const rotatedList = rotatePasswordRecipeInList([recipe], 'github.com', 'alice@lotus.net');
  assert.equal(rotatedList[0].counter, 2);
  const pwRotated = await derivePasswordForRecipe(seed, rotatedList[0]);
  assert.notEqual(pwRotated, pw1);
});

test('encrypted recipe vault persists to localStorage with zero plaintext passwords and supports search/delete', async () => {
  const seed = new Uint8Array(32).map((_, i) => (i + 19) & 0xff);
  const checkpoint = 'b'.repeat(64);
  const storage = createMemoryStorage();

  const r1 = createPasswordRecipe({ origin: 'github.com', username: 'alice' });
  const r2 = createPasswordRecipe({
    origin: 'lotus.net',
    username: 'alice@lotus.net',
    notes: 'Forum login',
  });
  const list = upsertPasswordRecipe(upsertPasswordRecipe([], r1), r2);
  const derived1 = await derivePasswordForRecipe(seed, r1);

  await savePasswordRecipes(seed, checkpoint, list, storage);

  // Stored JSON must be encrypted and must NOT contain origin, username, or derived password in plaintext
  const rawStored = storage.getItem(passwordRecipesStorageKey(checkpoint));
  assert.ok(rawStored);
  assert.equal(rawStored.includes('github.com'), false);
  assert.equal(rawStored.includes('alice@lotus.net'), false);
  assert.equal(rawStored.includes(derived1), false);

  const envelope = loadEncryptedRecipeVault(checkpoint, storage);
  assert.equal(envelope?.alg, 'AES-256-GCM');

  const loaded = await loadPasswordRecipes(seed, checkpoint, storage);
  assert.equal(loaded.length, 2);
  assert.equal(filterPasswordRecipes(loaded, 'forum').length, 1);
  assert.equal(filterPasswordRecipes(loaded, 'github').length, 1);

  const remaining = removePasswordRecipe(loaded, 'github.com', 'alice');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].origin, 'lotus.net');
});

test('wallet-nav routes more-passwords under More', () => {
  assert.equal(isMoreTabScreen('more-passwords'), true);
  assert.equal(backTargetForScreen('more-passwords'), 'more');
  assert.equal(backAriaLabelForScreen('more-passwords'), 'Back to More');
});
