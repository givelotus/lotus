<script setup>
useHead({
  title: 'Lotus Legacy',
  meta: [{
    name: 'description',
    content: 'Archival software releases, checksums, and protocol specifications for Lotus Legacy (Lotus v1).',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <aside class="archive-banner" role="note" aria-label="Archival notice">
      <strong>Archival documentation:</strong> You are viewing the Lotus Legacy (v1) archive.
      Building something new? Go to <NuxtLink to="/developers/">/developers/</NuxtLink> or
      <NuxtLink to="/downloads/">/downloads/</NuxtLink>.
    </aside>

    <h1>Lotus Legacy</h1>
    <p class="lead">Archival node software, checksums, and protocol specifications for Lotus Legacy (Lotus v1).</p>

    <h2 id="releases">Node release · v11.6.1</h2>
    <p>
      Published by Give Lotus on October 14, 2026 for Lotus Legacy node operators. Verify the
      SHA-256 checksum against the publisher’s list before running a binary.
    </p>
    <ul>
      <li>
        <a
          href="https://github.com/givelotus/lotus/releases/download/v11.6.1/lotus-v11.6.1-arm64-apple-darwin.tar.gz"
          >Lotus Legacy v11.6.1 · macOS for Apple silicon (.tar.gz)</a
        >
      </li>
      <li>
        <a
          href="https://github.com/givelotus/lotus/releases/download/v11.6.1/lotus-v11.6.1-x86_64-linux-gnu.tar.gz"
          >Lotus Legacy v11.6.1 · Linux for x86-64 (.tar.gz)</a
        >
      </li>
    </ul>
    <p>
      <a href="https://github.com/givelotus/lotus/releases/tag/v11.6.1"
        >Lotus Legacy v11.6.1 · release notes and source archive</a
      >
      ·
      <a
        href="https://github.com/givelotus/lotus/releases/download/v11.6.1/SHA256SUMS"
        >SHA-256 checksums</a
      >
    </p>

    <h3>Verify a download</h3>
    <p>
      Compare the checksum of your downloaded archive with its matching entry in
      <code>SHA256SUMS</code>. On macOS, run from the download directory:
    </p>
    <pre tabindex="0"><code>shasum -a 256 lotus-v11.6.1-arm64-apple-darwin.tar.gz</code></pre>

    <h2 id="specifications">Protocol specifications (Lotus v1)</h2>
    <ul>
      <li><a href="/legacy/specs/addresses/">Lotus v1 · Addresses</a></li>
      <li><a href="/legacy/specs/blockheader/">Lotus v1 · Block headers</a></li>
      <li><a href="/legacy/specs/txid/">Lotus v1 · Transaction identifiers</a></li>
      <li><a href="/legacy/specs/subsidy/">Lotus v1 · Block subsidy</a></li>
    </ul>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/"
        >Browse all Lotus v1 specifications at revision 00505898</a
      >
    </p>
    <p><NuxtLink to="/legacy/sdk/">Lotus Legacy Dart and Rust SDK quickstarts &rarr;</NuxtLink></p>

    <section class="market-note" aria-labelledby="legacy-market-status">
      <h2 id="legacy-market-status">Exchange status note</h2>
      <p>
        Exbitron previously listed Lotus Legacy XPI and announced its shutdown. No replacement
        exchange has been verified for buying, withdrawing, or selling Lotus Legacy XPI.
      </p>
    </section>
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

.lead {
  font-size: 1.1rem;
  max-width: 62ch;
}

.market-note {
  margin-top: 2.5rem;
  color: #4f4153;
}
</style>
