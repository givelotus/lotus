<script setup>
useHead({ title: "Legacy releases" });
</script>

<template>
  <main id="content" class="article">
    <p>
      <NuxtLink to="/build/">Build</NuxtLink> /
      <NuxtLink to="/build/documentation/">Documentation</NuxtLink>
    </p>
    <h1>Legacy releases</h1>
    <h2>Lotus V1 · v11.6.1</h2>
    <p>
      Published by Give Lotus on October 14, 2026. These archives are for node
      operators. Compatibility with the December mainnet upgrade has yet to be
      qualified for this build. Both platform downloads matched the publisher’s
      checksums on November 26, 2026.
    </p>
    <ul>
      <li>
        <a
          href="https://github.com/givelotus/lotus/releases/download/v11.6.1/lotus-v11.6.1-arm64-apple-darwin.tar.gz"
          >Lotus v11.6.1 · macOS for Apple silicon (.tar.gz)</a
        >
      </li>
      <li>
        <a
          href="https://github.com/givelotus/lotus/releases/download/v11.6.1/lotus-v11.6.1-x86_64-linux-gnu.tar.gz"
          >Lotus v11.6.1 · Linux for x86-64 (.tar.gz)</a
        >
      </li>
    </ul>
    <p>
      <a href="https://github.com/givelotus/lotus/releases/tag/v11.6.1"
        >Lotus v11.6.1 · release notes and source archive</a
      >
      ·
      <a
        href="https://github.com/givelotus/lotus/releases/download/v11.6.1/SHA256SUMS"
        >Lotus v11.6.1 · SHA-256 checksums</a
      >
    </p>
    <h2>Check the archive</h2>
    <p>
      Compare the checksum for your download with the line for its exact
      filename in the publisher’s list. For example, on macOS run this from the
      download directory.
    </p>
    <pre><code>shasum -a 256 lotus-v11.6.1-arm64-apple-darwin.tar.gz</code></pre>
    <h2>Legacy protocol specifications</h2>
    <ul>
      <li>
        <a
          href="https://raw.githubusercontent.com/givelotus/lotus/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/addresses.md"
          >Lotus V1 · Addresses</a
        >
      </li>
      <li>
        <a
          href="https://raw.githubusercontent.com/givelotus/lotus/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/blockheader.md"
          >Lotus V1 · Block headers</a
        >
      </li>
      <li>
        <a
          href="https://raw.githubusercontent.com/givelotus/lotus/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/txid.md"
          >Lotus V1 · Transaction identifiers</a
        >
      </li>
      <li>
        <a
          href="https://raw.githubusercontent.com/givelotus/lotus/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/subsidy.md"
          >Lotus V1 · Block subsidy</a
        >
      </li>
    </ul>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/"
        >Browse all Lotus V1 specifications at revision 00505898</a
      >
    </p>
  </main>
</template>
