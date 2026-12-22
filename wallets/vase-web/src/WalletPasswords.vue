<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  createPasswordRecipe,
  derivePasswordForRecipe,
  describeSiteRules,
  filterPasswordRecipes,
  loadPasswordRecipes,
  recipeKey,
  removePasswordRecipe,
  rotatePasswordRecipeInList,
  savePasswordRecipes,
  upsertPasswordRecipe,
} from './password-vault.js';

const props = defineProps({
  seed: { type: Uint8Array, required: true },
  checkpoint: { type: String, required: true },
});

const emit = defineEmits(['updated']);

const recipes = ref([]);
const searchQuery = ref('');
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const statusText = ref('');

// Add recipe form
const originInput = ref('');
const usernameInput = ref('');
const customLength = ref('');
const customDisallowed = ref('');
const appleRuleString = ref('');
const notesInput = ref('');
const showAddForm = ref(false);

// Ephemeral in-memory derived passwords (never persisted!)
const revealedPasswords = ref({});
const copiedKey = ref('');
const clipboardNotice = ref('');
let clipboardTimer = null;

const filteredRecipes = computed(() =>
  filterPasswordRecipes(recipes.value, searchQuery.value),
);

const detectedSiteRules = computed(() => {
  const raw = originInput.value.trim();
  if (!raw) return null;
  return describeSiteRules(raw);
});

function clearEphemeralSecrets() {
  revealedPasswords.value = {};
  copiedKey.value = '';
  clipboardNotice.value = '';
  if (clipboardTimer) {
    clearTimeout(clipboardTimer);
    clipboardTimer = null;
  }
}

function summarizeRecipeRules(recipe) {
  const rules = recipe?.rules;
  if (!rules) return 'Default (20 chars)';
  if (rules.mode === 'passphrase') {
    return `Passphrase (${rules.wordCount ?? 5} words)`;
  }
  const len = rules.length ?? rules.maxLength ?? rules.minLength ?? 20;
  const parts = [`${len} chars`];
  if (rules.disallowed) parts.push(`no "${rules.disallowed}"`);
  return parts.join(' · ');
}

async function refresh() {
  if (!props.seed || !props.checkpoint) return;
  loading.value = true;
  error.value = '';
  try {
    recipes.value = await loadPasswordRecipes(props.seed, props.checkpoint);
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not load password recipes.';
  } finally {
    loading.value = false;
  }
}

async function addRecipe() {
  if (saving.value) return;
  error.value = '';
  statusText.value = '';
  let nextRecipe;
  try {
    nextRecipe = createPasswordRecipe({
      origin: originInput.value,
      username: usernameInput.value,
      length: customLength.value,
      disallowed: customDisallowed.value,
      appleRuleString: appleRuleString.value,
      notes: notesInput.value,
    });
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Check the site domain and rules.';
    return;
  }

  saving.value = true;
  try {
    const nextList = upsertPasswordRecipe(recipes.value, nextRecipe);
    await savePasswordRecipes(props.seed, props.checkpoint, nextList);
    recipes.value = nextList;
    originInput.value = '';
    usernameInput.value = '';
    customLength.value = '';
    customDisallowed.value = '';
    appleRuleString.value = '';
    notesInput.value = '';
    showAddForm.value = false;
    statusText.value = `Saved recipe for ${nextRecipe.origin}.`;
    emit('updated');
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not save password recipe.';
  } finally {
    saving.value = false;
  }
}

async function toggleReveal(recipe) {
  const key = recipeKey(recipe);
  if (revealedPasswords.value[key]) {
    const next = { ...revealedPasswords.value };
    delete next[key];
    revealedPasswords.value = next;
    return;
  }
  error.value = '';
  try {
    const derived = await derivePasswordForRecipe(props.seed, recipe);
    revealedPasswords.value = { ...revealedPasswords.value, [key]: derived };
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not derive site password.';
  }
}

async function copyDerivedPassword(recipe) {
  const key = recipeKey(recipe);
  error.value = '';
  try {
    const derived =
      revealedPasswords.value[key] ?? (await derivePasswordForRecipe(props.seed, recipe));
    await navigator.clipboard.writeText(derived);
    copiedKey.value = key;
    clipboardNotice.value = `Copied password for ${recipe.origin} (auto-clears in 30s).`;
    if (clipboardTimer) clearTimeout(clipboardTimer);
    clipboardTimer = setTimeout(() => {
      copiedKey.value = '';
      clipboardNotice.value = '';
      if (typeof document !== 'undefined' && document.hasFocus?.()) {
        void navigator.clipboard?.writeText?.('').catch(() => {});
      }
      clipboardTimer = null;
    }, 30_000);
  } catch {
    error.value = 'Could not copy password to clipboard.';
  }
}

async function rotateRecipe(recipe) {
  if (saving.value) return;
  error.value = '';
  statusText.value = '';
  saving.value = true;
  const key = recipeKey(recipe);
  try {
    const nextList = rotatePasswordRecipeInList(recipes.value, recipe.origin, recipe.username);
    await savePasswordRecipes(props.seed, props.checkpoint, nextList);
    recipes.value = nextList;
    const rotated = nextList.find((r) => recipeKey(r) === key);
    if (rotated && revealedPasswords.value[key]) {
      const derived = await derivePasswordForRecipe(props.seed, rotated);
      revealedPasswords.value = { ...revealedPasswords.value, [key]: derived };
    }
    statusText.value = `Rotated ${recipe.origin} to version #${rotated?.counter ?? recipe.counter + 1}.`;
    emit('updated');
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not rotate recipe counter.';
  } finally {
    saving.value = false;
  }
}

async function deleteRecipe(recipe) {
  if (saving.value) return;
  error.value = '';
  statusText.value = '';
  saving.value = true;
  const key = recipeKey(recipe);
  try {
    const nextList = removePasswordRecipe(recipes.value, recipe.origin, recipe.username);
    await savePasswordRecipes(props.seed, props.checkpoint, nextList);
    recipes.value = nextList;
    if (revealedPasswords.value[key]) {
      const next = { ...revealedPasswords.value };
      delete next[key];
      revealedPasswords.value = next;
    }
    statusText.value = `Removed recipe for ${recipe.origin}.`;
    emit('updated');
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not remove recipe.';
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void refresh();
});

onBeforeUnmount(() => {
  clearEphemeralSecrets();
});
</script>

<template>
  <section class="wallet-passwords" aria-label="Deterministic passwords">
    <p class="small muted">
      Passwords are derived on-demand in memory from your unlocked Vase seed. Only encrypted site recipes are stored locally and synced during device pairing — zero passwords are ever saved.
    </p>

    <div class="passwords-toolbar">
      <input
        v-model="searchQuery"
        type="search"
        autocomplete="off"
        spellcheck="false"
        placeholder="Search domain, username, or note…"
        aria-label="Search password recipes"
      >
      <button
        type="button"
        class="secondary compact-btn"
        data-testid="passwords-toggle-add"
        @click="showAddForm = !showAddForm; error = ''"
      >
        {{ showAddForm ? 'Close' : '+ Add site' }}
      </button>
    </div>

    <form v-if="showAddForm" class="password-add-form" autocomplete="off" @submit.prevent="addRecipe">
      <label for="vase-pw-origin">Site domain</label>
      <input
        id="vase-pw-origin"
        v-model="originInput"
        type="text"
        required
        autocomplete="off"
        spellcheck="false"
        placeholder="github.com"
        :disabled="saving"
      >
      <p v-if="detectedSiteRules" class="small muted rule-hint">
        Default rules for <strong>{{ detectedSiteRules.origin }}</strong>: {{ detectedSiteRules.summary }}
      </p>

      <label for="vase-pw-username">Username or email</label>
      <input
        id="vase-pw-username"
        v-model="usernameInput"
        type="text"
        autocomplete="off"
        spellcheck="false"
        placeholder="alice@example.com"
        :disabled="saving"
      >

      <details class="custom-rules-details">
        <summary class="small muted">Optional custom rules &amp; notes</summary>
        <div class="custom-rules-fields">
          <label for="vase-pw-length">Length (4–128)</label>
          <input
            id="vase-pw-length"
            v-model="customLength"
            type="number"
            min="4"
            max="128"
            placeholder="Auto"
            :disabled="saving"
          >

          <label for="vase-pw-disallowed">Disallowed characters</label>
          <input
            id="vase-pw-disallowed"
            v-model="customDisallowed"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="e.g. &quot;'\"
            :disabled="saving"
          >

          <label for="vase-pw-apple-rules">Apple password-rules string (optional)</label>
          <input
            id="vase-pw-apple-rules"
            v-model="appleRuleString"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="minlength: 16; required: upper; required: lower; required: digit;"
            :disabled="saving"
          >

          <label for="vase-pw-notes">Notes (optional)</label>
          <input
            id="vase-pw-notes"
            v-model="notesInput"
            type="text"
            maxlength="200"
            autocomplete="off"
            placeholder="Work account"
            :disabled="saving"
          >
        </div>
      </details>

      <div class="actions">
        <button type="submit" data-testid="passwords-save-recipe" :disabled="saving || !originInput.trim()">
          {{ saving ? 'Saving…' : 'Save site recipe' }}
        </button>
      </div>
    </form>

    <p v-if="clipboardNotice" role="status" class="small password-status" data-testid="passwords-clipboard-notice">{{ clipboardNotice }}</p>
    <p v-else-if="statusText" role="status" class="small password-status">{{ statusText }}</p>
    <p v-if="error" role="alert" class="error small">{{ error }}</p>

    <p v-if="loading" role="status" class="small muted">Loading encrypted recipes…</p>
    <p v-else-if="filteredRecipes.length === 0" class="small muted">
      {{ recipes.length === 0 ? 'No site recipes yet. Add a site above to derive a deterministic password.' : 'No recipes match your search.' }}
    </p>

    <ul v-else class="password-recipe-list" data-testid="password-recipe-list">
      <li v-for="recipe in filteredRecipes" :key="recipeKey(recipe)" class="password-recipe-card">
        <div class="recipe-header">
          <div class="recipe-meta">
            <strong>{{ recipe.origin }}</strong>
            <span v-if="recipe.username" class="small muted">{{ recipe.username }}</span>
            <span class="small muted">v{{ recipe.counter }} · {{ summarizeRecipeRules(recipe) }}</span>
            <span v-if="recipe.notes" class="small muted">{{ recipe.notes }}</span>
          </div>
        </div>

        <div v-if="revealedPasswords[recipeKey(recipe)]" class="derived-password-box">
          <code class="derived-password-value" data-testid="derived-password-value">{{ revealedPasswords[recipeKey(recipe)] }}</code>
        </div>

        <div class="recipe-actions">
          <button
            type="button"
            class="secondary compact-btn"
            data-testid="password-copy-btn"
            @click="copyDerivedPassword(recipe)"
          >
            {{ copiedKey === recipeKey(recipe) ? 'Copied ✓' : 'Copy password' }}
          </button>
          <button
            type="button"
            class="secondary compact-btn"
            data-testid="password-reveal-btn"
            @click="toggleReveal(recipe)"
          >
            {{ revealedPasswords[recipeKey(recipe)] ? 'Hide' : 'Show' }}
          </button>
          <button
            type="button"
            class="secondary compact-btn"
            data-testid="password-rotate-btn"
            :disabled="saving"
            @click="rotateRecipe(recipe)"
          >
            Rotate (+1)
          </button>
          <button
            type="button"
            class="text-button compact-btn"
            :disabled="saving"
            @click="deleteRecipe(recipe)"
          >
            Remove
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.wallet-passwords {
  display: grid;
  gap: .85rem;
}
.passwords-toolbar {
  display: flex;
  gap: .5rem;
  align-items: center;
}
.passwords-toolbar input {
  flex: 1;
  min-width: 0;
}
.compact-btn {
  width: auto;
  flex: none;
}
.password-add-form,
.custom-rules-fields {
  display: grid;
  gap: .45rem;
}
.password-add-form {
  padding: .85rem;
  border: 1px solid var(--border-subtle);
  border-radius: .75rem;
  background: var(--bg-surface-elevated);
}
.custom-rules-details {
  margin-top: .25rem;
}
.custom-rules-fields {
  margin-top: .5rem;
}
.rule-hint,
.password-status {
  margin: 0;
}
.password-recipe-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: .65rem;
}
.password-recipe-card {
  display: grid;
  gap: .6rem;
  padding: .8rem .85rem;
  border: 1px solid var(--border-subtle);
  border-radius: .75rem;
  background: var(--bg-surface-elevated);
}
.recipe-meta {
  display: grid;
  gap: .15rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.derived-password-box {
  padding: .55rem .65rem;
  border-radius: .5rem;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow-x: auto;
}
.derived-password-value {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: .92rem;
  word-break: break-all;
}
.recipe-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .45rem;
  align-items: center;
}
</style>
