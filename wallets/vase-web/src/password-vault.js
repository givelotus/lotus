import {
  decryptRecipeVault,
  deriveSitePassword,
  encryptRecipeVault,
  getDefaultSiteRules,
  normalizeOrigin,
  parseApplePasswordRules,
  PASSWORD_RECIPES_DOMAIN,
  rotateRecipeCounter,
} from '../../../sdk/typescript/passwords/src/index.ts';

const STORAGE_PREFIX = 'vase-password-recipes:1:';
const MAX_VAULT_JSON_LENGTH = 262_144;

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function passwordRecipesStorageKey(checkpoint) {
  if (typeof checkpoint !== 'string' || !checkpoint.trim()) {
    throw new Error('Checkpoint is required for password recipe storage.');
  }
  return `${STORAGE_PREFIX}${checkpoint.trim()}`;
}

export function isValidEncryptedRecipeVault(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    value.version === 1 &&
    value.domain === PASSWORD_RECIPES_DOMAIN &&
    value.alg === 'AES-256-GCM' &&
    typeof value.iv === 'string' &&
    value.iv.length > 0 &&
    typeof value.ciphertext === 'string' &&
    value.ciphertext.length > 0
  );
}

export function loadEncryptedRecipeVault(checkpoint, storage) {
  const store = resolveStorage(storage);
  if (!store || typeof checkpoint !== 'string' || !checkpoint.trim()) return null;
  try {
    const raw = store.getItem(passwordRecipesStorageKey(checkpoint));
    if (!raw || raw.length > MAX_VAULT_JSON_LENGTH) return null;
    const parsed = JSON.parse(raw);
    return isValidEncryptedRecipeVault(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveEncryptedRecipeVault(checkpoint, envelope, storage) {
  const store = resolveStorage(storage);
  if (!store) throw new Error('Browser storage is unavailable.');
  if (!isValidEncryptedRecipeVault(envelope)) {
    throw new Error('Invalid encrypted password recipe vault.');
  }
  const serialized = JSON.stringify({
    version: envelope.version,
    domain: envelope.domain,
    alg: envelope.alg,
    iv: envelope.iv,
    ciphertext: envelope.ciphertext,
  });
  if (serialized.length > MAX_VAULT_JSON_LENGTH) {
    throw new Error('Password recipe vault exceeds storage limit.');
  }
  store.setItem(passwordRecipesStorageKey(checkpoint), serialized);
  return true;
}

export async function loadPasswordRecipes(seed, checkpoint, storage) {
  const envelope = loadEncryptedRecipeVault(checkpoint, storage);
  if (!envelope) return [];
  const recipes = await decryptRecipeVault(seed, envelope);
  return sortPasswordRecipes(recipes);
}

export async function savePasswordRecipes(seed, checkpoint, recipes, storage) {
  const sorted = sortPasswordRecipes(recipes);
  const envelope = await encryptRecipeVault(seed, sorted);
  saveEncryptedRecipeVault(checkpoint, envelope, storage);
  return envelope;
}

export function sortPasswordRecipes(recipes) {
  return [...(Array.isArray(recipes) ? recipes : [])].sort((a, b) =>
    String(a.origin ?? '').localeCompare(String(b.origin ?? ''), undefined, { sensitivity: 'base' }) ||
    String(a.username ?? '').localeCompare(String(b.username ?? ''), undefined, { sensitivity: 'base' }),
  );
}

export function describeSiteRules(originInput) {
  try {
    const normalized = normalizeOrigin(originInput);
    const rules = getDefaultSiteRules(normalized);
    const len = rules.length ?? rules.maxLength ?? rules.minLength ?? 20;
    const maxLen = rules.maxLength ? `, max ${rules.maxLength}` : '';
    const disallowed = rules.disallowed ? `, no "${rules.disallowed}"` : '';
    return {
      origin: normalized,
      rules,
      summary: `${len} chars${maxLen}${disallowed}`,
    };
  } catch {
    return null;
  }
}

export function createPasswordRecipe({
  origin,
  username = '',
  counter = 1,
  length,
  disallowed,
  appleRuleString,
  notes,
  now = new Date(),
}) {
  const normalizedOrigin = normalizeOrigin(origin);
  const cleanUsername = String(username ?? '').trim();
  const baseRules =
    typeof appleRuleString === 'string' && appleRuleString.trim()
      ? parseApplePasswordRules(appleRuleString.trim())
      : getDefaultSiteRules(normalizedOrigin);

  const mergedRules = { ...baseRules };
  if (length !== undefined && length !== null && length !== '') {
    const parsedLength = Number(length);
    if (!Number.isInteger(parsedLength) || parsedLength < 4 || parsedLength > 128) {
      throw new Error('Password length must be a whole number between 4 and 128.');
    }
    mergedRules.length = parsedLength;
    if (mergedRules.minLength !== undefined && parsedLength < mergedRules.minLength) {
      mergedRules.minLength = parsedLength;
    }
    if (mergedRules.maxLength !== undefined && parsedLength > mergedRules.maxLength) {
      mergedRules.maxLength = parsedLength;
    }
  }
  if (typeof disallowed === 'string' && disallowed.length > 0) {
    mergedRules.disallowed = disallowed;
  }

  const cleanCounter = Number.isInteger(Number(counter)) && Number(counter) >= 1
    ? Number(counter)
    : 1;
  const cleanNotes = typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 200) : undefined;

  return {
    origin: normalizedOrigin,
    username: cleanUsername,
    counter: cleanCounter,
    rules: mergedRules,
    ...(cleanNotes ? { notes: cleanNotes } : {}),
    updatedAt: now instanceof Date ? now.toISOString() : String(now),
  };
}

export function recipeKey(recipe) {
  return `${String(recipe?.origin ?? '').toLowerCase()}\u0000${String(recipe?.username ?? '').toLowerCase()}`;
}

export function upsertPasswordRecipe(recipes, nextRecipe) {
  const key = recipeKey(nextRecipe);
  const filtered = (Array.isArray(recipes) ? recipes : []).filter((r) => recipeKey(r) !== key);
  return sortPasswordRecipes([...filtered, nextRecipe]);
}

export function removePasswordRecipe(recipes, origin, username) {
  const target = recipeKey({ origin, username });
  return sortPasswordRecipes(
    (Array.isArray(recipes) ? recipes : []).filter((r) => recipeKey(r) !== target),
  );
}

export function rotatePasswordRecipeInList(recipes, origin, username, now = new Date()) {
  const target = recipeKey({ origin, username });
  return sortPasswordRecipes(
    (Array.isArray(recipes) ? recipes : []).map((r) =>
      recipeKey(r) === target ? rotateRecipeCounter(r, now) : r,
    ),
  );
}

export function filterPasswordRecipes(recipes, query) {
  const list = Array.isArray(recipes) ? recipes : [];
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!needle) return list;
  return list.filter((r) => {
    const origin = String(r.origin ?? '').toLowerCase();
    const username = String(r.username ?? '').toLowerCase();
    const notes = String(r.notes ?? '').toLowerCase();
    return origin.includes(needle) || username.includes(needle) || notes.includes(needle);
  });
}

export async function derivePasswordForRecipe(seed, recipe) {
  return deriveSitePassword(seed, recipe);
}

export {
  decryptRecipeVault,
  deriveSitePassword,
  encryptRecipeVault,
  getDefaultSiteRules,
  normalizeOrigin,
  parseApplePasswordRules,
  PASSWORD_RECIPES_DOMAIN,
  rotateRecipeCounter,
};
