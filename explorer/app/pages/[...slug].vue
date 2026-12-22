<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();
const path = computed(() => route.fullPath);
useHead({ title: 'Not found · Lotus Explorer' });
</script>

<template>
  <div class="explorer-page">
    <LotusEmptyState title="Unknown route" :description="'Unknown route: ' + path + '.'">
      <template #action>
        <UiButton to="/blocks" color="primary" unelevated rounded no-caps label="Go to Blocks" />
      </template>
    </LotusEmptyState>
  </div>
</template>
