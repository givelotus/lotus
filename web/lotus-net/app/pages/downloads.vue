<script setup>
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('downloads.pageTitle'),
  meta: [{
    name: 'description',
    content: () => t('downloads.metaDescription'),
  }],
})

const { public: config } = useRuntimeConfig()
const repository = 'https://github.com/givelotus/lotusd/releases'
const testnetVersion = 'lotus-v2-0.34.1-testnet.1'
const testnetRelease = repository + '/tag/' + testnetVersion
const testnetAssets = repository + '/download/' + testnetVersion
const testnetArchiveName = testnetVersion + '-linux-amd64.tar.gz'
const testnetArchive = testnetAssets + '/' + testnetArchiveName
const linuxDirectory = 'lotusd-5808431583dd-linux-amd64'

const linuxStart = [
  'sudo apt-get update &&',
  'sudo apt-get install --no-install-recommends libprotobuf32t64 libssl3t64 libzstd1 zlib1g libstdc++6 &&',
  'sha256sum --ignore-missing --check SHA256SUMS &&',
  'tar -xzf ' + testnetArchiveName + ' &&',
  'cd ' + linuxDirectory + ' &&',
  'mkdir -p testnet-data &&',
  './lotusd -testnet -datadir="$PWD/testnet-data" -listen=0',
].join('\n')

const linuxCheck = [
  './lotus-cli -testnet -datadir="$PWD/testnet-data" getpeerinfo',
  './lotus-cli -testnet -datadir="$PWD/testnet-data" getblockcount',
].join('\n')

const unixWalletStart = [
  'mkdir -p testnet-data',
  './bin/lotusd -testnet -datadir="$PWD/testnet-data" -listen=0',
].join('\n')

const unixWalletOpen = './bin/lotus-cli -testnet -datadir="$PWD/testnet-data" getwalletpwaurl'

const windowsWalletStart = [
  'New-Item -ItemType Directory -Force testnet-data',
  '.\\bin\\lotusd.exe -testnet -datadir="$PWD\\testnet-data" -listen=0',
].join('\n')

const windowsWalletOpen = '.\\bin\\lotus-cli.exe -testnet -datadir="$PWD\\testnet-data" getwalletpwaurl'

const buildFromSource = [
  'git clone https://github.com/givelotus/lotusd.git',
  'cd lotusd',
  'cmake -B build -GNinja -DBUILD_LOTUS_CHRONIK=ON',
  'cmake --build build --target lotusd lotus-cli',
].join('\n')

const compilerRepo = 'https://github.com/givelotus/lotus/releases'
const compilerVersion = 'lotus-compiler-v0.1.0'
const compilerRelease = compilerRepo + '/tag/' + compilerVersion
const compilerAssets = compilerRepo + '/download/' + compilerVersion
const compilerArchiveName = compilerVersion + '.tar.gz'
const compilerArchive = compilerAssets + '/' + compilerArchiveName

const compilerNpmInstall = [
  'npm install -g @givelotus/compiler',
  'lotus-contract-compile --explain W0701',
  '',
  '# Or run without a global install:',
  'npx -p @givelotus/compiler lotus-contract-compile --explain W0701',
].join('\n')

const compilerTarballVerify = [
  'curl -fsSLO ' + compilerArchive,
  'curl -fsSLO ' + compilerAssets + '/SHA256SUMS',
  'sha256sum --ignore-missing --check SHA256SUMS',
  'tar -xzf ' + compilerArchiveName,
].join('\n')

const compilerBuild = [
  'git clone https://github.com/givelotus/lotus.git',
  'cd lotus/tools/lotus-compiler',
  'npm ci && npm run build && npm test',
].join('\n')
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>{{ t('downloads.heading') }}</h1>
    <p class="lead">{{ t('downloads.lead') }}</p>

    <div class="download-grid">
      <article class="dl-card dl-card-featured">
        <p class="dl-tag">{{ t('downloads.node.tag') }}</p>
        <h2>{{ t('downloads.node.titlePrefix') }}<code>lotusd</code>{{ t('downloads.node.titleSuffix') }}</h2>
        <p>{{ t('downloads.node.body') }}</p>
        <div class="dl-actions">
          <a class="button" :href="testnetArchive">{{ t('downloads.node.ctaArchive') }}</a>
          <a :href="testnetAssets + '/SHA256SUMS'">{{ t('downloads.node.ctaChecksums') }}</a>
          <a :href="testnetRelease">{{ t('downloads.node.ctaReleaseNotes') }}</a>
        </div>
        <p class="dl-footnote"><a href="#linux-testnet">{{ t('downloads.node.linuxSetup') }}</a> · <a href="#build-from-source">{{ t('downloads.node.sourceBuild') }}</a></p>
      </article>

      <article class="dl-card">
        <p class="dl-tag">{{ t('downloads.compiler.tag') }}</p>
        <h2>{{ t('downloads.compiler.titlePrefix') }}<code>@givelotus/compiler</code>{{ t('downloads.compiler.titleSuffix') }}</h2>
        <p>{{ t('downloads.compiler.bodyBefore') }}<code>cu</code>{{ t('downloads.compiler.bodyAfter') }}</p>
        <div class="dl-actions">
          <a class="button" href="#compiler">{{ t('downloads.compiler.ctaNpm') }}</a>
          <a :href="compilerArchive">{{ t('downloads.compiler.ctaTarball') }}</a>
          <a :href="compilerAssets + '/SHA256SUMS'">{{ t('downloads.compiler.ctaChecksums') }}</a>
          <a :href="compilerRelease">{{ t('downloads.compiler.ctaReleaseNotes') }}</a>
        </div>
        <p class="dl-footnote">
          <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer">{{ t('downloads.compiler.npmPackage') }}</a> ·
          <a href="/developers/specs/lotus-language/">{{ t('downloads.compiler.languageSpec') }}</a> ·
          <a href="https://github.com/givelotus/lotus/blob/main/tools/lotus-compiler/examples/gallery/README.md" target="_blank" rel="noopener noreferrer">{{ t('downloads.compiler.contractGallery') }}</a>
        </p>
      </article>

      <article class="dl-card">
        <p class="dl-tag">{{ t('downloads.wallet.tag') }}</p>
        <h2>{{ t('downloads.wallet.title') }}</h2>
        <p>{{ t('downloads.wallet.body') }}</p>
        <div class="dl-actions">
          <a v-if="config.publicWallet" class="button-secondary" :href="config.publicWallet">{{ t('downloads.wallet.ctaOpen') }}</a>
          <NuxtLink v-else class="button-secondary" to="/wallets/#vase">{{ t('downloads.wallet.ctaStatus') }}</NuxtLink>
          <NuxtLink to="/wallets/#vase-native">{{ t('downloads.wallet.ctaNative') }}</NuxtLink>
        </div>
      </article>

      <article class="dl-card">
        <p class="dl-tag">{{ t('downloads.vectors.tag') }}</p>
        <h2>{{ t('downloads.vectors.title') }}</h2>
        <p>{{ t('downloads.vectors.body') }}</p>
        <ul class="dl-links">
          <li><a href="/developers/specs/examples/psbt-profile-vectors.json">{{ t('downloads.vectors.linkPsbt') }}</a></li>
          <li><a href="/developers/specs/browser-connect/">{{ t('downloads.vectors.linkBrowserConnect') }}</a></li>
          <li><a href="/developers/specs/vectors/index.json">{{ t('downloads.vectors.linkDirectory') }}</a></li>
        </ul>
      </article>
    </div>

    <h2 id="linux-testnet" tabindex="-1">Run the Linux x86-64 testnet node</h2>
    <p>
      Place the archive and <code>SHA256SUMS</code> in the same directory on Ubuntu 24.04 x86-64
      (or compatible Linux), verify the checksum, unpack, and launch <code>lotusd</code>:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Verify, unpack and start the Lotus testnet node"><code>{{ linuxStart }}</code></pre>
    <p>
      In a second terminal inside <code>{{ linuxDirectory }}</code>, verify WebSocket peering
      (<code>wss://testnet.lotus.net:11605/p2p/ws</code>) and block sync:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Check the connected peer and block count"><code>{{ linuxCheck }}</code></pre>
    <p class="note">
      Use fresh test keys—the testnet chain can be reset. To query local JSON-RPC and Chronik,
      see <NuxtLink to="/developers/#testnet-api">the developer API guide</NuxtLink>.
    </p>

    <h2 id="node-wallet" tabindex="-1">{{ t('downloads.nodeWallet.heading') }}</h2>
    <p>{{ t('downloads.nodeWallet.intro') }}</p>
    <h3>{{ t('downloads.nodeWallet.unixHeading') }}</h3>
    <p>{{ t('downloads.nodeWallet.archiveIntro') }}</p>
    <pre class="testnet-command" tabindex="0"><code>{{ unixWalletStart }}</code></pre>
    <p>{{ t('downloads.nodeWallet.secondTerminal') }}</p>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.nodeWallet.commandLabel')"><code>{{ unixWalletOpen }}</code></pre>
    <h3>{{ t('downloads.nodeWallet.windowsHeading') }}</h3>
    <p>{{ t('downloads.nodeWallet.archiveIntro') }}</p>
    <pre class="testnet-command" tabindex="0"><code>{{ windowsWalletStart }}</code></pre>
    <p>{{ t('downloads.nodeWallet.secondTerminal') }}</p>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.nodeWallet.commandLabel')"><code>{{ windowsWalletOpen }}</code></pre>
    <p>{{ t('downloads.nodeWallet.open') }}</p>
    <p>{{ t('downloads.nodeWallet.local') }} <a href="https://wallet.lotus.net">Vase</a>.</p>
    <p class="note">{{ t('downloads.nodeWallet.testnet') }}</p>

    <h2 id="compiler" tabindex="-1">Install the Lotus Compiler (<code>@givelotus/compiler</code>)</h2>
    <p>
      Install the published <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer"><code>@givelotus/compiler</code></a>
      CLI from npm (Node.js 20+), which provides <code>lotus-contract-compile</code>, <code>lotus-compile</code>, and the Edition 2026.2 <code>std/</code> contract library:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Install @givelotus/compiler from npm"><code>{{ compilerNpmInstall }}</code></pre>
    <p>
      Or download the standalone <a :href="compilerRelease" target="_blank" rel="noopener noreferrer"><code>{{ compilerVersion }}</code></a>
      tarball from GitHub Releases and verify its checksum against <code>SHA256SUMS</code>:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Download and verify the Lotus Compiler release tarball"><code>{{ compilerTarballVerify }}</code></pre>

    <h2 id="build-from-source">Build from source (macOS / ARM64 / Linux)</h2>
    <p>
      Developing on Apple Silicon, ARM64 Linux, or a custom toolchain? Build <code>lotusd</code>
      and <code>lotus-cli</code> with Chronik enabled directly from source using CMake and Ninja:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Build lotusd and lotus-cli from source"><code>{{ buildFromSource }}</code></pre>

    <h3 id="compiler-build">Build the Lotus Compiler</h3>
    <pre class="testnet-command" tabindex="0" aria-label="Build and test the Lotus Compiler"><code>{{ compilerBuild }}</code></pre>

    <section class="more-links">
      <h2>More resources</h2>
      <p>
        Explore the <NuxtLink to="/developers/#tools">SDKs and protocol stack</NuxtLink>,
        <NuxtLink to="/wallets/">choose a wallet</NuxtLink>, or visit the
        <NuxtLink to="/legacy/#releases">Lotus Legacy (v1) release archive</NuxtLink> for earlier node binaries.
      </p>
    </section>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 64ch;
}

.download-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  gap: 1.1rem;
  margin: 1.75rem 0 2.5rem;
}

.dl-card {
  display: flex;
  flex-direction: column;
  padding: 1.25rem 1.3rem;
  border: 1px solid #e4d7e7;
  border-radius: .8rem;
  background: #faf6fb;
}

.dl-card-featured {
  background: #f6edf8;
  border-color: #d6b8dc;
}

.dl-tag {
  margin: 0 0 .35rem;
  font-size: .8rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .05em;
  color: var(--purple);
}

.dl-card h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 .5rem;
  font-size: 1.45rem;
  line-height: 1.15;
}

.dl-card p {
  margin: 0 0 .9rem;
  font-size: .96rem;
}

.dl-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .65rem 1rem;
  margin-top: auto;
  font-weight: 650;
}

.button-secondary {
  display: inline-flex;
  align-items: center;
  border-radius: 2rem;
  border: 1.5px solid var(--purple);
  color: var(--purple);
  background: var(--paper);
  padding: .55rem 1.15rem;
  text-decoration: none;
  font-weight: 650;
}

.button-secondary:hover {
  background: #f6edf8;
}

.dl-footnote {
  margin: .8rem 0 0 !important;
  font-size: .86rem !important;
  color: #5b4660;
}

.dl-links {
  margin: 0;
  padding-left: 1.15rem;
  font-size: .94rem;
}

.dl-links li {
  margin: .35rem 0;
}

.testnet-command {
  max-width: 100%;
  max-inline-size: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.note {
  font-size: .95rem;
  color: #463a49;
}

.more-links {
  margin-top: 2.5rem;
}
</style>
