import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import pluginVue from 'eslint-plugin-vue';
import vueParser from 'vue-eslint-parser';

export default tseslint.config(
  {
    ignores: ['dist/**', 'dist-practice/**', 'dist-live/**', 'artifacts/**', '.nuxt/**', '.output/**', 'node_modules/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/essential'],
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        chrome: 'readonly',
        __VASE_MINING_ENABLED__: 'readonly',
        __VASE_REGTEST_CAPTURE__: 'readonly',
      },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
      eqeqeq: 'error',
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      'vue/multi-word-component-names': 'off',
    },
  },
  {
    files: ['src/**'],
    rules: {
      // Vase is built for Safari 16.4, Chrome 111 and Firefox 114, where this function is missing: a swap can lose its coins by it.
      'no-restricted-properties': ['error', { object: 'AbortSignal', property: 'any', message: 'Use anySignal of src/any-signal.js.' }],
    },
  },
  {
    files: ['extension/**/*.js'],
    languageOptions: {
      globals: {
        chrome: 'readonly',
        __VASE_EXTENSION_LOCAL_ORIGIN__: 'readonly',
        __VASE_EXTENSION_WALLET_ORIGIN__: 'readonly',
      },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      '@typescript-eslint/no-unused-vars': 'off',
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
      eqeqeq: 'error',
    },
  },
  {
    files: ['tests/**'],
    ignores: ['tests/vite-server.mjs'],
    rules: {
      'no-restricted-imports': ['error', { paths: [{
        name: 'vite', importNames: ['createServer'], message: 'Start Vite with startVite from tests/vite-server.mjs.',
      }] }],
    },
  },
);
