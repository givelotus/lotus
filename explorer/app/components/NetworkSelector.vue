<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useExplorer } from '~/composables/useExplorer';
import { networkSwitchPath } from '~/utils/routes';

// One host can serve several networks. Each entry is a plain link to the same
// view under the other network's path, where the server hands the page that
// network's configuration. The list itself comes from the server.
const route = useRoute();
const explorer = useExplorer();
const networks = computed(() => explorer.state.config.networks.map(network => ({
  ...network,
  current: network.base === explorer.state.config.networkBase,
  href: networkSwitchPath(network.base, route.path),
})));
</script>

<template>
  <nav v-if="networks.length > 1" class="explorer-networks" aria-label="Network" data-testid="network-selector">
    <a
      v-for="network in networks"
      :key="network.id"
      :href="network.href"
      class="explorer-networks__link"
      :aria-current="network.current ? 'true' : undefined"
    >
      {{ network.name }}
    </a>
  </nav>
</template>
