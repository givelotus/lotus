<script setup>
useHead({ title: "Lotus Legacy" });
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Lotus Legacy</h1>
    <p>Software and technical references for the original Lotus network.</p>
    <p>Exbitron previously listed XPI and announced its shutdown. We haven’t
      verified a replacement where someone can buy and withdraw XPI to a wallet
      on the original network, or sell it for cash.</p>
    <h2 id="releases">Node release · v11.6.1</h2>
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
    <h3>Verify a download</h3>
    <p>
      Compare the checksum for your download with the line for its exact
      filename in the publisher’s list. For example, on macOS run this from the
      download directory.
    </p>
    <pre><code>shasum -a 256 lotus-v11.6.1-arm64-apple-darwin.tar.gz</code></pre>
    <h2 id="specifications">Protocol specifications</h2>
    <ul>
      <li>
        <a
          href="/legacy/specs/00505898/addresses/"
          >Lotus V1 · Addresses</a
        >
      </li>
      <li>
        <a
          href="/legacy/specs/00505898/blockheader/"
          >Lotus V1 · Block headers</a
        >
      </li>
      <li>
        <a
          href="/legacy/specs/00505898/txid/"
          >Lotus V1 · Transaction identifiers</a
        >
      </li>
      <li>
        <a
          href="/legacy/specs/00505898/subsidy/"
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
    <p><NuxtLink to="/legacy/sdk/">Legacy Dart and Rust SDK quickstarts</NuxtLink></p>
  </main>
</template>
