<script setup lang="ts">
// Who can spend a coin: the address of an ordinary payment, else its branches.
import { computed } from 'vue';
import type { ObjectValue } from '~~/src/client';
import { outputAddress } from '~~/src/address-watches';
import { nativeHrp } from '~~/src/network-base';
import { shortHash } from '~/utils/format';
import { useExplorer } from '~/composables/useExplorer';

const props = defineProps<{ coin: ObjectValue | null }>();
const explorer = useExplorer();
const address = computed(() => props.coin && outputAddress(props.coin, explorer.state.config.watchHrp || nativeHrp(), explorer.state.config.hashOrder));
const branches = computed(() => (props.coin?.branches ?? []) as string[]);
</script>

<template>
  <NuxtLink v-if="address" class="mono" :to="'/address/' + address" :title="address">{{ shortHash(address, 12, 6) }}</NuxtLink>
  <span v-else-if="branches.length">
    <NuxtLink class="mono" :to="'/branches?root=' + branches[0]" :title="branches[0]">{{ shortHash(branches[0]!, 8, 6) }}</NuxtLink>
    <template v-if="branches.length > 1"> +{{ branches.length - 1 }}</template>
  </span>
  <template v-else>—</template>
</template>
