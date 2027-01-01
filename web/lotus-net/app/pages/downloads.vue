<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import releaseData from '~/data/releases.json'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'
import { platformFiles, platformLabel, visitorPlatforms } from '../utils/downloads'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const fullPageTitle = computed(() => `${t('downloads.pageTitle')} · Lotus`)
const metaDescription = computed(() => t('downloads.metaDescription'))

useHead({
  title: () => t('downloads.pageTitle'),
  meta: [{
    name: 'description',
    content: metaDescription,
  }],
})
useSeoMeta({
  ogTitle: fullPageTitle,
  ogDescription: metaDescription,
  ogUrl: canonicalUrl,
  twitterTitle: fullPageTitle,
  twitterDescription: metaDescription,
})

const { public: config } = useRuntimeConfig()

// Published releases, collected by scripts/releases.mjs at build time.
const releaseSections = [
  { id: 'node', repository: 'givelotus/lotusd' },
  { id: 'miner', repository: 'givelotus/lotus' },
  { id: 'vase', repository: 'givelotus/lotus' },
  { id: 'ecashd', repository: 'givelotus/ecashd' },
].map(section => ({ ...section, release: releaseData.products[section.id] }))
const megabytes = bytes => (bytes / 1048576).toFixed(1) + ' MB'
const repository = 'https://github.com/givelotus/lotusd/releases'
const minerRepository = 'https://github.com/givelotus/lotus/releases'
// The node card and the Linux steps follow the newest published node release,
// so a site build after a release needs no edit here. Until one is published
// the card links to the release list instead of to files that do not exist.
const nodeRelease = releaseData.products.node
// A release also carries a -debug archive per platform; link the ordinary one.
const nodeLinux = nodeRelease ? nodeRelease.files.find(file => file.platform === 'Linux x86-64' && !file.name.includes('-debug.')) || null : null
const minerRelease = releaseData.products.miner
const vaseRelease = releaseData.products.vase

// Each card offers the file for the visitor's own system. The page is generated once
// for everyone, so the system is known only in the browser; until then, and where
// there is no build for it, the button leads to the list of all files.
const ownPlatforms = ref([])
onMounted(async () => {
  const { userAgent, maxTouchPoints, userAgentData } = navigator
  ownPlatforms.value = visitorPlatforms(userAgent, maxTouchPoints)
  const hints = await userAgentData?.getHighEntropyValues(['architecture']).catch(() => null)
  if (hints) ownPlatforms.value = visitorPlatforms(userAgent, maxTouchPoints, hints.architecture)
})
const nodeFiles = platformFiles(nodeRelease?.files ?? [])
const minerFiles = platformFiles(minerRelease?.files ?? [])
const vaseFiles = platformFiles(vaseRelease?.files ?? [])
const ownFile = files => files.find(file => ownPlatforms.value.includes(file.platform))
const nodeOwn = computed(() => ownFile(nodeFiles))
const minerOwn = computed(() => ownFile(minerFiles))
const vaseOwn = computed(() => ownFile(vaseFiles))
const downloadText = file => file ? t('downloads.ctaPlatform', { platform: platformLabel(file.platform) }) : t('downloads.ctaBinaries')
// Each archive unpacks to lotus-<version>/ with the programs in bin/.
const linuxDirectory = nodeLinux ? nodeLinux.tag.replace(/^lotus-v/, 'lotus-') : 'lotus-*'

const linuxStart = nodeLinux ? [
  'sudo apt-get update &&',
  'sudo apt-get install --no-install-recommends libprotobuf32t64 libssl3t64 libzstd1 zlib1g libstdc++6 &&',
  'sha256sum --ignore-missing --check SHA256SUMS &&',
  'tar -xzf ' + nodeLinux.name + ' &&',
  'cd ' + linuxDirectory + ' &&',
  'mkdir -p testnet-data &&',
  './bin/lotusd -testnet -datadir="$PWD/testnet-data"',
].join('\n') : ''

const linuxCheck = [
  './bin/lotus-cli -testnet -datadir="$PWD/testnet-data" getpeerinfo',
  './bin/lotus-cli -testnet -datadir="$PWD/testnet-data" getblockcount',
].join('\n')

// The node serves its own wallet on the port it answers commands on (10604 on
// mainnet, 11604 on testnet). This command prints a link that signs the browser in.
const nodeWalletMainnet = './bin/lotus-cli getwalletpwaurl'
const nodeWalletTestnet = './bin/lotus-cli -testnet -datadir="$PWD/testnet-data" getwalletpwaurl'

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

const compilerNpmInstall = computed(() => [
  'npm install -g @givelotus/compiler',
  'lotus-contract-compile --explain W0701',
  'lotus-token init my-token',
  '',
  t('downloads.compilerInstall.npxComment'),
  'npx -p @givelotus/compiler lotus-contract-compile --explain W0701',
].join('\n'))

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
        <div v-if="nodeRelease" class="dl-actions">
          <LotusButton :href="nodeOwn?.url ?? '#release-node'" variant="primary">{{ downloadText(nodeOwn) }}</LotusButton>
          <a v-if="nodeRelease.checksums" :href="nodeRelease.checksums">{{ t('downloads.node.ctaChecksums') }}</a>
          <a :href="nodeRelease.url">{{ t('downloads.node.ctaReleaseNotes') }}</a>
        </div>
        <p v-else>
          {{ t('downloads.releases.none') }}
          <a :href="repository">{{ t('downloads.releases.all') }}</a>
        </p>
        <p v-if="nodeFiles.length" class="dl-footnote">
          <template v-for="(file, index) in nodeFiles" :key="file.name"><template v-if="index"> · </template><a :href="file.url">{{ platformLabel(file.platform) }}</a></template>
        </p>
        <p class="dl-footnote"><a href="#linux-testnet">{{ t('downloads.node.linuxSetup') }}</a> · <a href="#node-wallet">{{ t('downloads.nodeWallet.link') }}</a> · <a href="#build-from-source">{{ t('downloads.node.sourceBuild') }}</a></p>
      </LotusCard>

      <LotusCard class="dl-card">
        <p class="dl-tag">{{ t('downloads.miner.tag') }}<template v-if="minerRelease"> · {{ minerRelease.tag }}</template></p>
        <h2>{{ t('downloads.miner.titlePrefix') }}<code>lotus-miner</code>{{ t('downloads.miner.titleSuffix') }}</h2>
        <p>{{ t('downloads.miner.body') }}</p>
        <div v-if="minerRelease" class="dl-actions">
          <LotusButton :href="minerOwn?.url ?? '#release-miner'" variant="primary">{{ downloadText(minerOwn) }}</LotusButton>
          <a v-if="minerRelease.checksums" :href="minerRelease.checksums">{{ t('downloads.miner.ctaChecksums') }}</a>
          <a :href="minerRelease.url">{{ t('downloads.miner.ctaReleaseNotes') }}</a>
        </div>
        <p v-else>
          {{ t('downloads.releases.none') }}
          <a :href="minerRepository">{{ t('downloads.releases.all') }}</a>
        </p>
        <p class="dl-footnote">
          <template v-for="file in minerFiles" :key="file.name"><a :href="file.url">{{ platformLabel(file.platform) }}</a> · </template>
          <a href="https://github.com/givelotus/lotus/tree/main/miner" target="_blank" rel="noopener noreferrer">{{ t('downloads.miner.sourceSetup') }}</a>
        </p>
      </LotusCard>

      <LotusCard class="dl-card">
        <p class="dl-tag">{{ t('downloads.compiler.tag', { version: COMPILER_VERSION_TAG }) }}</p>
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
          <a :href="vaseOwn?.url ?? '#release-vase'">{{ vaseOwn ? downloadText(vaseOwn) : t('downloads.wallet.ctaInstall') }}</a>
          <a v-if="vaseRelease" :href="vaseRelease.url">{{ t('downloads.releases.notes') }}</a>
        </div>
        <p v-if="vaseFiles.length" class="dl-footnote">
          <template v-for="(file, index) in vaseFiles" :key="file.name"><template v-if="index"> · </template><a :href="file.url">{{ platformLabel(file.platform) }}</a></template>
        </p>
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

    <h2 id="linux-testnet" tabindex="-1">{{ t('downloads.linuxTestnet.heading') }}</h2>
    <i18n-t keypath="downloads.linuxTestnet.unpackIntro" tag="p" scope="global">
      <template #checksums><code>SHA256SUMS</code></template>
      <template #daemon><code>lotusd</code></template>
    </i18n-t>
    <pre v-if="nodeLinux" class="testnet-command" tabindex="0" :aria-label="t('downloads.linuxTestnet.startAria')"><code>{{ linuxStart }}</code></pre>
    <p v-else class="note">
      {{ t('downloads.releases.none') }}
      <a :href="repository">{{ t('downloads.releases.all') }}</a>
    </p>
    <i18n-t keypath="downloads.linuxTestnet.verifyIntro" tag="p" scope="global">
      <template #dir><code>{{ linuxDirectory }}</code></template>
      <template #wsUrl><code>wss://testnet.lotus.net:11605/p2p/ws</code></template>
    </i18n-t>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.linuxTestnet.checkAria')"><code>{{ linuxCheck }}</code></pre>
    <i18n-t keypath="downloads.linuxTestnet.note" tag="p" class="note" scope="global">
      <template #apiGuide>
        <NuxtLink :to="lp('/developers/#testnet-api')">{{ t('downloads.linuxTestnet.apiGuideLink') }}</NuxtLink>
      </template>
    </i18n-t>

    <h2 id="node-wallet" tabindex="-1">{{ t('downloads.nodeWallet.heading') }}</h2>
    <i18n-t keypath="downloads.nodeWallet.intro" tag="p" scope="global">
      <template #dir><code>{{ linuxDirectory }}</code></template>
    </i18n-t>
    <p>{{ t('downloads.nodeWallet.mainnetLabel') }}</p>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.nodeWallet.mainnetAria')"><code>{{ nodeWalletMainnet }}</code></pre>
    <p>{{ t('downloads.nodeWallet.testnetLabel') }}</p>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.nodeWallet.testnetAria')"><code>{{ nodeWalletTestnet }}</code></pre>
    <i18n-t keypath="downloads.nodeWallet.open" tag="p" scope="global">
      <template #field><code>url</code></template>
      <template #mainnetUrl><code>http://127.0.0.1:10604/wallet/</code></template>
      <template #testnetUrl><code>http://127.0.0.1:11604/wallet/</code></template>
    </i18n-t>
    <p>{{ t('downloads.nodeWallet.expiry') }}</p>
    <i18n-t keypath="downloads.nodeWallet.keys" tag="p" scope="global">
      <template #vase>
        <a v-if="config.publicWallet" :href="config.publicWallet">Vase</a>
        <NuxtLink v-else :to="lp('/wallets/#vase')">Vase</NuxtLink>
      </template>
    </i18n-t>
    <p class="note">{{ t('downloads.nodeWallet.testnetNote') }}</p>

    <i18n-t id="compiler" keypath="downloads.compilerInstall.heading" tag="h2" tabindex="-1" scope="global">
      <template #pkg><code>@givelotus/compiler</code></template>
      <template #version>{{ COMPILER_VERSION_TAG }}</template>
    </i18n-t>
    <i18n-t keypath="downloads.compilerInstall.npmIntro" tag="p" scope="global">
      <template #pkg>
        <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer"><code>@givelotus/compiler</code></a>
      </template>
      <template #version><code>{{ COMPILER_VERSION_TAG }}</code></template>
      <template #compileCmd><code>lotus-contract-compile</code></template>
      <template #shortCmd><code>lotus-compile</code></template>
      <template #tokenCmd><code>lotus-token</code></template>
      <template #stdPkg><code>std@0.2.0</code></template>
      <template #gallery>
        <a href="https://github.com/givelotus/lotus/blob/main/tools/lotus-compiler/examples/gallery/README.md" target="_blank" rel="noopener noreferrer">{{ t('downloads.compilerInstall.galleryLink') }}</a>
      </template>
    </i18n-t>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.compilerInstall.npmAria', { pkg: '@givelotus/compiler' })"><code>{{ compilerNpmInstall }}</code></pre>
    <i18n-t keypath="downloads.compilerInstall.tarballIntro" tag="p" scope="global">
      <template #release>
        <a :href="compilerRelease" target="_blank" rel="noopener noreferrer"><code>{{ compilerVersion }}</code></a>
      </template>
      <template #checksums><code>SHA256SUMS</code></template>
      <template #latestVersion><code>{{ COMPILER_VERSION_TAG }}</code></template>
      <template #tokenCmd><code>lotus-token</code></template>
      <template #stdPkg><code>std@0.2.0</code></template>
    </i18n-t>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.compilerInstall.tarballAria')"><code>{{ compilerTarballVerify }}</code></pre>

    <h2 id="build-from-source">{{ t('downloads.sourceBuild.heading') }}</h2>
    <i18n-t keypath="downloads.sourceBuild.intro" tag="p" scope="global">
      <template #daemon><code>lotusd</code></template>
      <template #cli><code>lotus-cli</code></template>
    </i18n-t>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.sourceBuild.nodeAria')"><code>{{ buildFromSource }}</code></pre>

    <h3 id="compiler-build">{{ t('downloads.sourceBuild.compilerHeading') }}</h3>
    <pre class="testnet-command" tabindex="0" :aria-label="t('downloads.sourceBuild.compilerAria')"><code>{{ compilerBuild }}</code></pre>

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
                <tr v-for="file in section.release.files" :key="file.url">
                  <th scope="row">{{ file.platform }}</th>
                  <td><a :href="file.url">{{ file.name }}</a><template v-if="file.tag !== section.release.tag"> · <a :href="file.release">{{ file.tag }}</a></template></td>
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
      <h2>{{ t('downloads.moreResources.heading') }}</h2>
      <i18n-t keypath="downloads.moreResources.body" tag="p" scope="global">
        <template #sdks>
          <NuxtLink :to="lp('/developers/#tools')">{{ t('downloads.moreResources.sdksLink') }}</NuxtLink>
        </template>
        <template #wallets>
          <NuxtLink :to="lp('/wallets/')">{{ t('downloads.moreResources.walletsLink') }}</NuxtLink>
        </template>
      </i18n-t>
      <i18n-t keypath="downloads.moreResources.legacyNote" tag="p" scope="global">
        <template #legacy>
          <NuxtLink :to="lp('/legacy/#node-downloads')">{{ t('downloads.moreResources.legacyLink') }}</NuxtLink>
        </template>
      </i18n-t>
      <p>
        <NuxtLink :to="lp('/domain-notice/')">{{ t('downloads.moreResources.domainNoticeLink') }}</NuxtLink>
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

.dl-actions a {
  display: inline-flex;
  align-items: center;
  min-block-size: 2.75rem;
  min-inline-size: 2.75rem;
}

.dl-footnote {
  margin: .8rem 0 0 !important;
  font-size: .86rem !important;
  color: #5b4660;
}

.dl-footnote a {
  white-space: nowrap;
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
