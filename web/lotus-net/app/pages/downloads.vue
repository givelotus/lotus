<script setup>
useHead({ title: "Downloads" });
const repository = 'https://github.com/givelotus/lotusd/releases';
const testnetVersion = 'lotus-v2-0.34.1-testnet.1';
const testnetRelease = repository + '/tag/' + testnetVersion;
const testnetAssets = repository + '/download/' + testnetVersion;
const testnetArchiveName = testnetVersion + '-linux-amd64.tar.gz';
const testnetArchive = testnetAssets + '/' + testnetArchiveName;
const linuxDirectory = 'lotusd-5808431583dd-linux-amd64';
const linuxStart = [
  'sudo apt-get update &&',
  'sudo apt-get install --no-install-recommends libprotobuf32t64 libssl3t64 libzstd1 zlib1g libstdc++6 &&',
  'sha256sum --ignore-missing --check SHA256SUMS &&',
  'tar -xzf ' + testnetArchiveName + ' &&',
  'cd ' + linuxDirectory + ' &&',
  'mkdir -p testnet-data &&',
  './lotusd -testnet -datadir="$PWD/testnet-data" -listen=0',
].join('\n');
const linuxCheck = [
  './lotus-cli -testnet -datadir="$PWD/testnet-data" getpeerinfo',
  './lotus-cli -testnet -datadir="$PWD/testnet-data" getblockcount',
].join('\n');
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Downloads</h1>
    <h2>Lotus node · Temporary testnet</h2>
    <p>Run the Linux x86-64 prerelease <code>0.34.1-testnet.1</code> to try peering. On November 30, 2026,
      a fresh node joined the public seed over WebSocket and synced block 1. Vase Web payments are still in private testing.</p>
    <ul>
      <li><a :href="testnetArchive">Download Linux x86-64 (.tar.gz)</a></li>
      <li><a :href="testnetAssets + '/SHA256SUMS'">Download SHA-256 checksums</a></li>
      <li><a :href="testnetRelease">Release notes and setup details</a></li>
    </ul>
    <h3 id="linux-testnet" tabindex="-1">Join the testnet from Linux</h3>
    <p>These commands were checked on Ubuntu 24.04 x86-64. Put the archive and
      <code>SHA256SUMS</code> in the same folder and open a terminal there. The first two
      commands install the runtime libraries this release needs.</p>
    <pre class="testnet-command" tabindex="0" aria-label="Verify, unpack and start the Lotus testnet node"><code>{{ linuxStart }}</code></pre>
    <p>Leave the node running. In another terminal, open the extracted
      <code>{{ linuxDirectory }}</code> folder and check the peer and the number of blocks synced.</p>
    <pre class="testnet-command" tabindex="0" aria-label="Check the connected peer and block count"><code>{{ linuxCheck }}</code></pre>
    <p>Look for <code>wss://testnet.lotus.net:11605/p2p/ws</code> in the peer list.
      After sync, the block count should be at least 1. Press Ctrl+C in the first
      terminal to stop. Use fresh test keys. This test chain can be reset.</p>
    <h2>Lotus development files</h2>
    <ul>
      <li>
        <a
          href="/developers/specs/00505898/browser-connect/"
          >Multi-chain wallet connection · protocol specification</a
        >
      </li>
      <li>
        <a
          href="/developers/specs/00505898/examples/psbt-profile-vectors.json"
          >Lotus · transaction-format test cases (JSON)</a
        >
      </li>
    </ul>
    <p>Both files come from public source revision <code>00505898</code>.</p>
    <h2>Vase Web</h2>
    <p><NuxtLink to="/wallets/#vase">Check Vase Web release status</NuxtLink>.</p>
    <h2>Vase Native</h2>
    <p>The <NuxtLink to="/wallets/#vase-native">iOS and Android app</NuxtLink> is in development.
      A verified APK, TestFlight build and app store downloads are pending.</p>
    <h2>Developer tools</h2>
    <p>Find the <NuxtLink to="/developers/#tools">SDK and compiler source directories</NuxtLink> or <NuxtLink to="/developers/#quickstart">run the transaction encoding example</NuxtLink>.</p>
    <p>Looking for an earlier node binary? <NuxtLink to="/legacy/#releases">Find versioned legacy releases and checksums</NuxtLink>.</p>
    <h2>Get a wallet</h2>
    <p>
      To receive Lotus or pay someone,
      <NuxtLink to="/wallets/">choose a wallet</NuxtLink> for your device.
    </p>
  </main>
</template>

<style scoped>
.testnet-command {
  max-inline-size: 100%;
  overflow-x: auto;
}
</style>
