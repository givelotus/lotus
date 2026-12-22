<template>
  <div
    class="ui-password-strength"
    :class="`ui-password-strength--${result.tier}`"
    data-ui-password-strength
    :data-tier="result.tier"
    :data-bits="result.bits"
  >
    <div class="ui-password-strength__bars" aria-hidden="true">
      <span
        v-for="step in 4"
        :key="step"
        class="ui-password-strength__bar"
        :class="{ 'ui-password-strength__bar--filled': result.level >= step }"
        data-ui-password-strength-bar
      />
    </div>

    <div class="ui-password-strength__meta" role="status" aria-live="polite">
      <span class="ui-password-strength__label">{{ tierLabel }}</span>
      <span
        v-if="showEntropy && result.tier !== 'empty'"
        class="ui-password-strength__bits"
        data-ui-password-strength-bits
      >
        {{ bitsLabel }}
      </span>
    </div>

    <p
      v-if="showMatch"
      class="ui-password-strength__match"
      :class="matches ? 'ui-password-strength__match--ok' : 'ui-password-strength__match--bad'"
      data-ui-password-match
      :data-match="matches ? 'true' : 'false'"
      role="status"
      aria-live="polite"
    >
      {{ matches ? resolvedMatchLabel : resolvedMismatchLabel }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiTranslate } from '../../../src/helpers/ui-context'
import {
  evaluatePasswordStrength,
  formatPasswordBits,
} from '../../../src/utils/password'

const props = withDefaults(
  defineProps<{
    /** The password being evaluated. */
    password?: string
    /**
     * Optional confirmation value. When provided and non-empty, a match / mismatch
     * badge is rendered. Leave `undefined` to hide the badge entirely.
     */
    confirmPassword?: string
    /** Minimum characters before a password can rise above the `short` tier. */
    minLength?: number
    /** Show the `~N bits` entropy readout. */
    showEntropy?: boolean
    /**
     * Optional custom entropy estimator (e.g. wrapping zxcvbn). Receives the
     * password and returns estimated bits. Defaults to the built-in lean heuristic.
     */
    estimator?: (password: string) => number
    /** Optional label overrides (each also resolves via `provideUiTranslate`). */
    emptyLabel?: string
    shortLabel?: string
    weakLabel?: string
    fairLabel?: string
    goodLabel?: string
    strongLabel?: string
    matchLabel?: string
    mismatchLabel?: string
  }>(),
  {
    password: '',
    confirmPassword: undefined,
    minLength: 12,
    showEntropy: true,
    estimator: undefined,
    emptyLabel: undefined,
    shortLabel: undefined,
    weakLabel: undefined,
    fairLabel: undefined,
    goodLabel: undefined,
    strongLabel: undefined,
    matchLabel: undefined,
    mismatchLabel: undefined,
  },
)

const translate = useUiTranslate()

const result = computed(() =>
  evaluatePasswordStrength(
    props.password,
    props.minLength,
    props.estimator && props.password ? props.estimator(props.password) : undefined,
  ),
)

const bitsLabel = computed(() => formatPasswordBits(result.value.bits))

const tierLabel = computed(() => {
  const r = result.value
  switch (r.tier) {
    case 'empty':
      return translate(
        'passwordStrengthEmpty',
        props.emptyLabel,
        `At least ${props.minLength} characters`,
      )
    case 'short':
      return translate(
        'passwordStrengthShort',
        props.shortLabel,
        `${r.length}/${props.minLength} characters`,
      )
    case 'weak':
      return translate('passwordStrengthWeak', props.weakLabel, 'Weak')
    case 'fair':
      return translate('passwordStrengthFair', props.fairLabel, 'Fair')
    case 'good':
      return translate('passwordStrengthGood', props.goodLabel, 'Good')
    default:
      return translate('passwordStrengthStrong', props.strongLabel, 'Strong')
  }
})

const resolvedMatchLabel = computed(() =>
  translate('passwordsMatch', props.matchLabel, 'Passwords match'),
)
const resolvedMismatchLabel = computed(() =>
  translate('passwordsMismatch', props.mismatchLabel, 'Passwords do not match'),
)

const showMatch = computed(
  () => typeof props.confirmPassword === 'string' && props.confirmPassword.length > 0,
)
const matches = computed(() => props.confirmPassword === props.password)
</script>
