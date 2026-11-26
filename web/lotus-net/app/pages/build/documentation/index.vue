<script setup>
useHead({ title: "Documentation" });
</script>

<template>
  <main id="content" class="article">
    <p><NuxtLink to="/build/">Build</NuxtLink></p>
    <h1>Documentation</h1>
    <h2>Lotus V2 in development</h2>
    <p>
      Read the
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2"
        >Lotus V2 specifications at revision 00505898</a
      >
      for the proposed rules, network profiles and examples.
    </p>
    <h2>Legacy releases</h2>
    <p>
      Find versioned node software, checksums and older protocol specifications
      in
      <NuxtLink to="/build/documentation/legacy-releases/"
        >Legacy releases</NuxtLink
      >.
    </p>
  </main>
</template>
