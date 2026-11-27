<script setup>
useHead({ title: "Build" });
</script>

<template>
  <main id="content" class="article">
    <h1>Build with Lotus.</h1>
    <h2>Start with Lotus V2</h2>
    <p>
      Building a wallet or connecting an app? The
      <NuxtLink to="/v2/">Lotus V2 guide</NuxtLink> links the proposed payment
      and browser connection formats. Use the
      <NuxtLink to="/downloads/">development files</NuxtLink> to check a
      transaction parser offline.
    </p>
    <h2>SDK examples for the current network</h2>
    <p>
      Try a recorded Lotus address or block before you connect a wallet to a
      node. These examples run against the V1 SDKs from a public revision of the
      repository.
    </p>
    <h2>Get the source</h2>
    <pre><code>git clone https://github.com/givelotus/lotus.git
    cd lotus
    git checkout --detach 00505898840826b09be2ecbb4c176f37b4e040c9</code></pre>
    <h2 id="dart">Dart SDK quickstart</h2>
    <p>
      With Dart 3.11 or newer installed, run this from the repository root. The
      test creates a Lotus address and checks that decoding it recovers the same
      network, type and payload.
    </p>
    <pre><code>cd sdk/dart
    dart pub get
    dart test test/lotus_test/xaddress_test.dart</code></pre>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/sdk/dart"
        >Dart signing, address and Chronik examples</a
      >
    </p>
    <h2 id="rust">Rust SDK quickstart</h2>
    <p>
      From the repository root, run the mainnet fixture tests. They check
      recorded blocks and transactions without connecting to a node. The
      workspace pins Rust 1.93.0. Check the SDK README for native build
      prerequisites.
    </p>
    <pre><code>cd sdk/rust
    cargo test -p bitcoinsuite-core --test test_lotus_mainnet --locked</code></pre>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/sdk/rust"
        >Rust prerequisites and SDK reference</a
      >
    </p>
    <h2 id="specifications">Documentation</h2>
    <p>
      Find development specifications and archived releases in the
      <NuxtLink to="/build/documentation/">Documentation</NuxtLink>.
    </p>
  </main>
</template>
