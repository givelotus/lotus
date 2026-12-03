<script setup>
useHead({
  title: 'Legacy SDK quickstarts',
  meta: [{
    name: 'description',
    content: 'Archival Dart and Rust SDK quickstarts for Lotus Legacy (Lotus v1).',
  }],
})

const getSource = `git clone https://github.com/givelotus/lotus.git
cd lotus
git checkout --detach 00505898840826b09be2ecbb4c176f37b4e040c9`

const dartCommands = `cd sdk/dart
dart pub get
dart test test/lotus_test/xaddress_test.dart`

const rustCommands = `cd sdk/rust
cargo test -p bitcoinsuite-core --test test_lotus_mainnet --locked`
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <aside class="archive-banner" role="note" aria-label="Archival notice">
      <strong>Archival documentation:</strong> You are viewing the Lotus Legacy (v1) archive.
      Building something new? Go to <NuxtLink to="/developers/">/developers/</NuxtLink> or
      <NuxtLink to="/downloads/">/downloads/</NuxtLink>.
    </aside>

    <p><NuxtLink to="/legacy/">&larr; Lotus Legacy</NuxtLink></p>
    <h1>Legacy SDK quickstarts</h1>
    <p>
      Verify a recorded Lotus Legacy address or block before connecting a wallet to a node.
      These examples run against the Lotus v1 SDKs at a pinned public revision.
    </p>

    <h2>Get the source</h2>
    <pre tabindex="0"><code>{{ getSource }}</code></pre>

    <h2 id="dart">Dart SDK quickstart</h2>
    <p>
      With Dart 3.11 or newer installed, run from the repository root. The test encodes a
      Lotus Legacy address and confirms decoding recovers the same network, type, and payload.
    </p>
    <pre tabindex="0"><code>{{ dartCommands }}</code></pre>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/sdk/dart"
        >Dart signing, address, and Chronik examples</a
      >
    </p>

    <h2 id="rust">Rust SDK quickstart</h2>
    <p>
      From the repository root, run the mainnet fixture tests to verify recorded Lotus Legacy
      blocks and transactions offline. The workspace pins Rust 1.93.0; check the SDK README for
      native build prerequisites.
    </p>
    <pre tabindex="0"><code>{{ rustCommands }}</code></pre>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/sdk/rust"
        >Rust prerequisites and SDK reference</a
      >
    </p>
  </main>
</template>

<style scoped>
.archive-banner {
  margin-bottom: 1.5rem;
  padding: .9rem 1.15rem;
  border: 1px solid #d6b8dc;
  border-left: 4px solid var(--purple);
  border-radius: .65rem;
  background: #f6edf8;
  font-size: .96rem;
}
</style>
