<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import releaseData from '~/data/releases.json'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('downloads.pageTitle'),
  meta: [{
    name: 'description',
    content: () => t('downloads.metaDescription'),
  }],
})

const { public: config } = useRuntimeConfig()

// Published releases, collected by scripts/releases.mjs at build time.
const releaseSections = [
  { id: 'node', repository: 'givelotus/lotusd' },
  { id: 'miner', repository: 'givelotus/lotus' },
  { id: 'legacy', repository: 'givelotus/lotusd' },
  { id: 'ecashd', repository: 'givelotus/ecashd' },
].map(section => ({ ...section, release: releaseData.products[section.id] }))
const megabytes = bytes => (bytes / 1048576).toFixed(1) + ' MB'
const repository = 'https://github.com/givelotus/lotusd/releases'
const minerRepository = 'https://github.com/givelotus/lotus/releases'
// The node card and the Linux steps follow the newest published node release,
// so a site build after a release needs no edit here. Until one is published
// the card links to the release list instead of to files that do not exist.
const nodeRelease = releaseData.products.node
const nodeLinux = nodeRelease ? nodeRelease.files.find(file => file.platform === 'Linux x86-64') || null : null
const minerRelease = releaseData.products.miner
// Each archive unpacks to a directory named after its source revision.
const linuxDirectory = 'lotusd-*-linux-amd64'

const linuxStart = nodeLinux ? [
  'sudo apt-get update &&',
  'sudo apt-get install --no-install-recommends libprotobuf32t64 libssl3t64 libzstd1 zlib1g libstdc++6 &&',
  'sha256sum --ignore-missing --check SHA256SUMS &&',
  'tar -xzf ' + nodeLinux.name + ' &&',
  'cd ' + linuxDirectory + ' &&',
  'mkdir -p testnet-data &&',
  './lotusd -testnet -datadir="$PWD/testnet-data"',
].join('\n') : ''

const linuxCheck = [
  './lotus-cli -testnet -datadir="$PWD/testnet-data" getpeerinfo',
  './lotus-cli -testnet -datadir="$PWD/testnet-data" getblockcount',
].join('\n')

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
  'lotus-token init my-token',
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
      <LotusCard tone="tinted" class="dl-card">
        <p class="dl-tag">{{ t('downloads.node.tag') }}<template v-if="nodeRelease"> · {{ nodeRelease.tag }}</template></p>
        <h2>{{ t('downloads.node.titlePrefix') }}<code>lotusd</code>{{ t('downloads.node.titleSuffix') }}</h2>
        <p>{{ t('downloads.node.body') }}</p>
        <div v-if="nodeLinux" class="dl-actions">
          <LotusButton :href="nodeLinux.url" variant="primary">{{ t('downloads.node.ctaArchive') }}</LotusButton>
          <a v-if="nodeRelease.checksums" :href="nodeRelease.checksums">{{ t('downloads.node.ctaChecksums') }}</a>
          <a :href="nodeRelease.url">{{ t('downloads.node.ctaReleaseNotes') }}</a>
        </div>
        <p v-else>
          {{ t('downloads.releases.none') }}
          <a :href="repository">{{ t('downloads.releases.all') }}</a>
        </p>
        <p class="dl-footnote"><a href="#linux-testnet">{{ t('downloads.node.linuxSetup') }}</a> · <a href="#build-from-source">{{ t('downloads.node.sourceBuild') }}</a></p>
      </LotusCard>

      <LotusCard class="dl-card">
        <p class="dl-tag">{{ t('downloads.miner.tag') }}<template v-if="minerRelease"> · {{ minerRelease.tag }}</template></p>
        <h2>{{ t('downloads.miner.titlePrefix') }}<code>lotus-miner</code>{{ t('downloads.miner.titleSuffix') }}</h2>
        <p>{{ t('downloads.miner.body') }}</p>
        <div v-if="minerRelease" class="dl-actions">
          <LotusButton href="#release-miner" variant="primary">{{ t('downloads.miner.ctaDownloads') }}</LotusButton>
          <a v-if="minerRelease.checksums" :href="minerRelease.checksums">{{ t('downloads.miner.ctaChecksums') }}</a>
          <a :href="minerRelease.url">{{ t('downloads.miner.ctaReleaseNotes') }}</a>
        </div>
        <p v-else>
          {{ t('downloads.releases.none') }}
          <a :href="minerRepository">{{ t('downloads.releases.all') }}</a>
        </p>
        <p class="dl-footnote">
          <template v-if="minerRelease">
            <template v-for="(file, index) in minerRelease.files" :key="file.name">
              <a :href="file.url">{{ file.platform }}</a><template v-if="index < minerRelease.files.length - 1"> · </template>
            </template>
            ·
          </template>
          <a href="https://github.com/givelotus/lotus/tree/main/miner" target="_blank" rel="noopener noreferrer">{{ t('downloads.miner.sourceSetup') }}</a>
        </p>
      </LotusCard>

      <LotusCard class="dl-card">
        <p class="dl-tag">{{ t('downloads.compiler.tag') }}</p>
        <h2>{{ t('downloads.compiler.titlePrefix') }}<code>@givelotus/compiler</code>{{ t('downloads.compiler.titleSuffix') }}</h2>
        <p>{{ t('downloads.compiler.bodyBefore') }}<code>cu</code>{{ t('downloads.compiler.bodyAfter') }}</p>
        <div class="dl-actions">
          <LotusButton href="#compiler" variant="primary">{{ t('downloads.compiler.ctaNpm') }}</LotusButton>
          <a :href="compilerArchive">{{ t('downloads.compiler.ctaTarball') }}</a>
          <a :href="compilerAssets + '/SHA256SUMS'">{{ t('downloads.compiler.ctaChecksums') }}</a>
          <a :href="compilerRelease">{{ t('downloads.compiler.ctaReleaseNotes') }}</a>
        </div>
        <p class="dl-footnote">
          <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer">{{ t('downloads.compiler.npmPackage') }}</a> ·
          <a href="/developers/specs/lotus-language/">{{ t('downloads.compiler.languageSpec') }}</a> ·
          <a href="https://github.com/givelotus/lotus/blob/main/tools/lotus-compiler/examples/gallery/README.md" target="_blank" rel="noopener noreferrer">{{ t('downloads.compiler.contractGallery') }}</a>
        </p>
      </LotusCard>

      <LotusCard class="dl-card">
        <p class="dl-tag">{{ t('downloads.wallet.tag') }}</p>
        <h2>{{ t('downloads.wallet.title') }}</h2>
        <p>{{ t('downloads.wallet.body') }}</p>
        <div class="dl-actions">
          <LotusButton v-if="config.publicWallet" :href="config.publicWallet" variant="secondary">{{ t('downloads.wallet.ctaOpen') }}</LotusButton>
          <LotusButton v-else to="/wallets/#vase" variant="secondary">{{ t('downloads.wallet.ctaStatus') }}</LotusButton>
          <NuxtLink :to="lp('/wallets/#vase-native')">{{ t('downloads.wallet.ctaNative') }}</NuxtLink>
        </div>
      </LotusCard>

      <LotusCard class="dl-card">
        <p class="dl-tag">{{ t('downloads.vectors.tag') }}</p>
        <h2>{{ t('downloads.vectors.title') }}</h2>
        <p>{{ t('downloads.vectors.body') }}</p>
        <ul class="dl-links">
          <li><a href="/developers/specs/examples/psbt-profile-vectors.json">{{ t('downloads.vectors.linkPsbt') }}</a></li>
          <li><a href="/developers/specs/browser-connect/">{{ t('downloads.vectors.linkBrowserConnect') }}</a></li>
          <li><a href="/developers/specs/vectors/index.json">{{ t('downloads.vectors.linkDirectory') }}</a></li>
        </ul>
      </LotusCard>
    </div>

    <h2 id="linux-testnet" tabindex="-1">Run the Linux x86-64 testnet node</h2>
    <p>
      Place the archive and <code>SHA256SUMS</code> in the same directory on Ubuntu 24.04 x86-64
      (or compatible Linux), verify the checksum, unpack, and launch <code>lotusd</code>:
    </p>
    <pre v-if="nodeLinux" class="testnet-command" tabindex="0" aria-label="Verify, unpack and start the Lotus testnet node"><code>{{ linuxStart }}</code></pre>
    <p v-else class="note">
      {{ t('downloads.releases.none') }}
      <a :href="repository">{{ t('downloads.releases.all') }}</a>
    </p>
    <p>
      In a second terminal inside <code>{{ linuxDirectory }}</code>, verify WebSocket peering
      (<code>wss://testnet.lotus.net:11605/p2p/ws</code>) and block sync:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Check the connected peer and block count"><code>{{ linuxCheck }}</code></pre>
    <p class="note">
      Use fresh test keys—the testnet chain can be reset. To query local JSON-RPC and Chronik,
      see <NuxtLink :to="lp('/developers/#testnet-api')">the developer API guide</NuxtLink>.
    </p>

    <h2 id="compiler" tabindex="-1">Install the Lotus Compiler (<code>@givelotus/compiler</code> v0.4.0)</h2>
    <p>
      Install the published <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer"><code>@givelotus/compiler</code></a>
      (<code>v0.4.0</code>) CLI from npm (Node.js 20+), which provides <code>lotus-contract-compile</code>, <code>lotus-compile</code>,
      the <code>lotus-token</code> CLI, and the built-in Edition 2026.3 <code>std@0.2.0</code> package. Browse complete examples in the
      <a href="https://github.com/givelotus/lotus/blob/main/tools/lotus-compiler/examples/gallery/README.md" target="_blank" rel="noopener noreferrer">Contract Gallery</a>:
    </p>
    <pre class="testnet-command" tabindex="0" aria-label="Install @givelotus/compiler from npm"><code>{{ compilerNpmInstall }}</code></pre>
    <p>
      Need an offline archive? The earlier standalone <a :href="compilerRelease" target="_blank" rel="noopener noreferrer"><code>{{ compilerVersion }}</code></a>
      GitHub Releases tarball remains available with its <code>SHA256SUMS</code> checksum file (for the latest <code>v0.4.0</code> release with
      <code>lotus-token</code> and <code>std@0.2.0</code>, install via npm above or build from source below):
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

    <section id="releases" class="dl-releases" tabindex="-1">
      <h2>{{ t('downloads.releases.heading') }}</h2>
      <p>{{ t('downloads.releases.lead') }}</p>
      <article v-for="section in releaseSections" :id="'release-' + section.id" :key="section.id" class="dl-release">
        <h3>{{ t('downloads.releases.' + section.id + '.title') }}</h3>
        <p>{{ t('downloads.releases.' + section.id + '.body') }}</p>
        <template v-if="section.release">
          <p class="dl-release-meta">
            <strong>{{ section.release.name }}</strong>
            <span v-if="section.release.prerelease" class="dl-pill">{{ t('downloads.releases.prerelease') }}</span>
            <span>{{ t('downloads.releases.published', { date: section.release.published }) }}</span>
          </p>
          <div class="dl-table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t('downloads.releases.colPlatform') }}</th>
                  <th scope="col">{{ t('downloads.releases.colFile') }}</th>
                  <th scope="col">{{ t('downloads.releases.colSize') }}</th>
                  <th scope="col">SHA-256</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="file in section.release.files" :key="file.name">
                  <th scope="row">{{ file.platform }}</th>
                  <td><a :href="file.url">{{ file.name }}</a></td>
                  <td>{{ megabytes(file.size) }}</td>
                  <td><code v-if="file.sha256" class="dl-hash">{{ file.sha256 }}</code></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="dl-footnote">
            <a v-if="section.release.checksums" :href="section.release.checksums">SHA256SUMS</a>
            <template v-if="section.release.checksums"> · </template>
            <a :href="section.release.url">{{ t('downloads.releases.notes') }}</a> ·
            <a :href="'https://github.com/' + section.release.repository + '/releases'">{{ t('downloads.releases.all') }}</a>
          </p>
        </template>
        <p v-else class="dl-footnote">
          {{ t('downloads.releases.none') }}
          <a :href="'https://github.com/' + section.repository + '/releases'">{{ t('downloads.releases.all') }}</a>
        </p>
      </article>
    </section>

    <section class="more-links">
      <h2>More resources</h2>
      <p>
        Explore the <NuxtLink :to="lp('/developers/#tools')">SDKs and protocol stack</NuxtLink>,
        <NuxtLink :to="lp('/wallets/')">choose a wallet</NuxtLink>, or visit the
        <NuxtLink :to="lp('/legacy/#releases')">Lotus Legacy (v1) release archive</NuxtLink> for earlier node binaries.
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

.download-grid .dl-card {
  display: flex;
  flex-direction: column;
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

.dl-releases { margin-top: 2.5rem; }
.dl-release { margin: 1.5rem 0 2rem; }
.dl-release-meta { display: flex; flex-wrap: wrap; gap: .4rem .8rem; align-items: baseline; margin-bottom: .6rem; }
.dl-pill { padding: .05rem .5rem; border: 1px solid #c9b3cf; border-radius: 1rem; font-size: .8rem; }
.dl-table-wrap { overflow-x: auto; border: 1px solid #e4d7e7; border-radius: .6rem; }
.dl-table-wrap table { width: 100%; border-collapse: collapse; font-size: .92rem; }
.dl-table-wrap th, .dl-table-wrap td { padding: .5rem .75rem; text-align: left; vertical-align: top; border-bottom: 1px solid #efe6f1; }
.dl-table-wrap tbody tr:last-child th, .dl-table-wrap tbody tr:last-child td { border-bottom: 0; }
.dl-table-wrap thead th { background: #faf6fb; font-size: .82rem; }
.dl-table-wrap td:nth-child(3) { white-space: nowrap; font-variant-numeric: tabular-nums; }
.dl-hash { display: block; max-width: 22ch; overflow-wrap: anywhere; font-size: .78rem; }
</style>
