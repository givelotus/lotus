<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import LotusButton from '../../components/ui/LotusButton.vue'
import LotusCard from '../../components/ui/LotusCard.vue'
import type {
  BoundValue,
  CompilerEdition,
  ContractArtifact,
  Diagnostic,
  DiagnosticJson,
  OptimizerVersion,
} from '../../../../../tools/lotus-compiler/dist/browser.js'

type BrowserCompilerModule = typeof import('../../../../../tools/lotus-compiler/dist/browser.js')

interface PresetDefinition {
  id: string
  labelKey: string
  contract: string
  source: string
  bindings: Record<string, Record<string, BoundValue>>
}

interface ParsedContractParam {
  name: string
  type: string
}

interface ParsedContractSummary {
  name: string
  kind: 'contract' | 'token'
  params: ParsedContractParam[]
}

interface WalletCheckItem {
  id: string
  kind: 'invariant' | 'in' | 'out'
  method?: string
  reads: string[]
  scriptHex: string
  bytes: number
}

const { t } = useI18n({ useScope: 'global' })
const lp = useLocalizedHref()

useHead({
  title: () => t('playground.metaTitle'),
  meta: [
    {
      name: 'description',
      content: () => t('playground.metaDescription'),
    },
  ],
})

const PUB_OWNER = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const PUB_GUARDIAN = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
const PUB_GOV = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9'
const P256_GEN_COMPRESSED = '026b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'
const HASH_FILL = '11'.repeat(32)

const PRESETS: PresetDefinition[] = [
  {
    id: 'vault-dbc',
    labelKey: 'playground.presets.vaultDbc',
    contract: 'VaultDbC',
    source: `pragma edition "2026.3";
pragma optimizer "v2";

/// @entity lotus:gallery/vault-dbc
/// @intent Time-locked custody vault with consensus merge guard and wallet pre-flight checks.
/// @assumption fee_model = external_wallet_input (vault coin value is preserved in full on preserve)
/// @assumption recovery_clock = block_height (guardian recovery uses check_lock(1, recovery_height))
/// @notice Two-path custody vault: owner preserves the vault value; guardian recovers after recovery_height.
contract VaultDbC<owner: PublicKey, guardian: PublicKey, recovery_height: Int> {
    // Consensus invariant: applies unconditionally to every method (preserve and recover),
    // preventing multi-input vault merge hazards without duplicating loop code.
    invariant {
        vaults = 0;
        for input in tx.inputs {
            if input.is_spend {
                if input.coin.requires_branch(this.root) { vaults += 1; }
            }
        }
        require(vaults == 1);
    }

    // Wallet-enforced invariant: 0 consensus bytes/cu; runs locally in SDK VM before signing.
    wallet invariant {
        require(this.coin.value > 0);
        out_count = 0;
        for output in tx.outputs {
            out_count += 1;
        }
        require(out_count >= 1);
    }

    /// @notice Spend the vault coin while preserving its exact value, token_id, and MAST branch.
    /// @param signature BIP-340 signature from the vault owner.
    function preserve(signature: Signature)
        in {
            require(owner != guardian);
        }
        out {
            require(tx.outputs[0].token_id == this.coin.token_id);
            require(tx.outputs[0].value == this.coin.value);
            require(tx.outputs[0].continues_branch(this.root));
        }
        wallet out {
            count = 0;
            for output in tx.outputs {
                count += 1;
            }
            require(count == 1);
        }
    {
        require(checksig(signature, owner));
    }

    /// @notice Recover funds to the guardian after recovery_height blocks.
    /// @param signature BIP-340 signature from the guardian key.
    function recover(signature: Signature) {
        require(check_lock(1, recovery_height));
        require(checksig(signature, guardian));
    }
}`,
    bindings: {
      VaultDbC: {
        owner: PUB_OWNER,
        guardian: PUB_GUARDIAN,
        recovery_height: '1000',
      },
    },
  },
  {
    id: 'passkey-guard',
    labelKey: 'playground.presets.passkeyGuard',
    contract: 'PasskeyGuard',
    source: `pragma edition "2026.3";
pragma optimizer "v2";

/// @entity lotus:gallery/passkey-guard
/// @intent Authorize spends using a WebAuthn or Apple Secure Enclave P-256 hardware key.
/// @assumption curve_profile = secp256r1_alg_1 (870 cu CHECKDATASIG over SHA-256 of FULL sighash)
/// @notice P-256 passkey guard verifying 64-byte compact low-S ECDSA signatures against sighash(0).
contract PasskeyGuard<p256_pk: Bytes(33)> {
    wallet invariant {
        require(this.coin.value > 0);
    }

    /// @notice Authorize a spend with a P-256 passkey signature.
    /// @param sig 64-byte compact low-S P-256 signature (r || s).
    function spend(sig: Bytes(64)) {
        require(checkdatasig(sig, sha256(bytes32(sighash(0))), p256_pk, 1));
    }
}`,
    bindings: {
      PasskeyGuard: {
        p256_pk: P256_GEN_COMPRESSED,
      },
    },
  },
  {
    id: 'htlc',
    labelKey: 'playground.presets.htlc',
    contract: 'Htlc',
    source: `pragma edition "2026.3";
pragma optimizer "v2";

/// @entity lotus:gallery/htlc
/// @intent Atomic swap hash time-locked contract with preimage claim and height-locked refund.
/// @assumption timelock_clock = block_height (refund unlocks at or after refund_height)
/// @notice Two-branch HTLC: recipient claims with SHA-256 preimage; sender refunds after refund_height.
contract Htlc<recipient: PublicKey, sender: PublicKey, digest: Bytes32, refund_height: Int> {
    invariant {
        require(recipient != sender);
    }

    /// @notice Claim funds by revealing the 32-byte SHA-256 preimage.
    /// @param signature Recipient BIP-340 signature.
    /// @param preimage 32-byte secret whose SHA-256 equals digest.
    function claim(signature: Signature, preimage: Bytes32) {
        require(sha256(preimage) == digest);
        require(checksig(signature, recipient));
    }

    /// @notice Reclaim funds after refund_height blocks.
    /// @param signature Sender BIP-340 signature.
    function refund(signature: Signature) {
        require(check_lock(1, refund_height));
        require(checksig(signature, sender));
    }
}`,
    bindings: {
      Htlc: {
        recipient: PUB_OWNER,
        sender: PUB_GUARDIAN,
        digest: HASH_FILL,
        refund_height: '850000',
      },
    },
  },
  {
    id: 'fungible-token',
    labelKey: 'playground.presets.fungibleToken',
    contract: 'FungibleRules',
    source: `pragma edition "2026.3";
pragma optimizer "v2";

/// @entity lotus:gallery/fungible-token
/// @notice Holder wallet branch paired with FungibleRules on every token UTXO.
contract TokenWallet<owner: PublicKey> {
    function spend(signature: Signature) {
        require(checksig(signature, owner));
    }
}

/// @interface lotus/interface/lrc20-transfer-rules/1
interface LRC20TransferRules {
    function transfer();
}

/// @notice Transfer covenant requiring every same-token output to retain FungibleRules plus a holder branch.
contract FungibleRules implements LRC20TransferRules {
    function transfer() {
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
            }
        }
    }
}

/// @notice Native L1 fungible token mint authority binding issued outputs to FungibleRules.
token FungibleToken<issuer: PublicKey> {
    function issue(amount: Amount, signature: Signature) {
        require(checksig(signature, issuer));
        for output in tx.outputs {
            if output.token_id == this.root {
                require(output.requires_branch(contract_root(FungibleRules)));
                require(!output.exclusive_branch(contract_root(FungibleRules)));
            }
        }
    }
}`,
    bindings: {
      FungibleToken: { issuer: PUB_OWNER },
      TokenWallet: { owner: PUB_GUARDIAN },
      FungibleRules: {},
    },
  },
  {
    id: 'upgradable-token-rules',
    labelKey: 'playground.presets.upgradableTokenRules',
    contract: 'UpgradableRules',
    source: `pragma edition "2026.3";
pragma optimizer "v2";

/// @entity lotus:gallery/upgradable-token-rules
/// @notice Holder wallet branch paired with UpgradableRules.
contract UpgradableTokenWallet<owner: PublicKey> {
    function spend(signature: Signature) {
        require(checksig(signature, owner));
    }
}

/// @interface lotus/interface/lrc20-transfer-rules/1
interface LRC20TransferRules {
    function transfer();
}

/// @notice In-place upgradable token covenant via governance checkdatasig attestation.
contract UpgradableRules<governance: PublicKey> implements LRC20TransferRules {
    function transfer() {
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
            }
        }
    }

    function upgrade_contract(
        new_rules: ContractRootHash,
        upgrade_version: Int,
        gov_sig: Signature
    ) {
        require(upgrade_version > 0);
        require(new_rules != this.root);
        require(
            checkdatasig(
                gov_sig,
                blake3(
                    cat(
                        bytes32(this.coin.token_id),
                        cat(bytes32(new_rules), num2bin(upgrade_version, 8))
                    )
                ),
                governance,
                0
            )
        );

        in_total = 0;
        for input in tx.inputs {
            if input.is_spend && input.coin.token_id == this.coin.token_id {
                require(input.coin.requires_branch(this.root));
                in_total += input.coin.value;
            }
        }

        out_total = 0;
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(new_rules));
                require(!output.exclusive_branch(new_rules));
                out_total += output.value;
            }
        }
        require(out_total == in_total);
    }
}

/// @notice Native L1 token mint binding initial outputs to UpgradableRules.
token UpgradableToken<issuer: PublicKey, initial_rules: ContractRootHash> {
    function issue(amount: Amount, signature: Signature) {
        require(checksig(signature, issuer));
        for output in tx.outputs {
            if output.token_id == this.root {
                require(output.requires_branch(initial_rules));
                require(!output.exclusive_branch(initial_rules));
            }
        }
    }
}`,
    bindings: {
      UpgradableRules: { governance: PUB_GOV },
      UpgradableTokenWallet: { owner: PUB_GUARDIAN },
      UpgradableToken: { issuer: PUB_OWNER, initial_rules: HASH_FILL },
    },
  },
]

const specs = '/developers/specs/'

const compilerApi = ref<BrowserCompilerModule | null>(null)
const compilerLoading = ref(true)
const compilerLoadError = ref<string | null>(null)

const selectedPresetId = ref<string>(PRESETS[0]!.id)
const sourceCode = ref<string>(PRESETS[0]!.source)
const selectedContract = ref<string>(PRESETS[0]!.contract)
const bindingsByContract = ref<Record<string, Record<string, BoundValue>>>(
  structuredClone(PRESETS[0]!.bindings),
)
const selectedEdition = ref<'auto' | CompilerEdition>('auto')
const selectedOptimizer = ref<'auto' | OptimizerVersion>('auto')
const activeTab = ref<'diagnostics' | 'bytecode' | 'semantics' | 'walletChecks'>('diagnostics')

const detectedContracts = ref<ParsedContractSummary[]>([])
const sourceEdition = ref<CompilerEdition | undefined>(undefined)
const sourceOptimizer = ref<OptimizerVersion | undefined>(undefined)

const isCompiling = ref(false)
const artifact = ref<ContractArtifact | null>(null)
const verifyStatus = ref<{ ok: boolean; message?: string } | null>(null)
const lintWarnings = ref<Diagnostic[]>([])
const compileDiagnostics = ref<Diagnostic[]>([])
const diagnosticJsonItems = ref<DiagnosticJson[]>([])
const clangDiagnosticsText = ref('')
const semanticsHash = ref<string | null>(null)
const methodCuMap = ref<Record<string, string>>({})

const shareCopied = ref(false)
const sourceCopied = ref(false)
const copiedFieldKey = ref<string | null>(null)

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let copyTimer: ReturnType<typeof setTimeout> | null = null
let shareTimer: ReturnType<typeof setTimeout> | null = null

function cloneBindings(
  input: Record<string, Record<string, BoundValue>>,
): Record<string, Record<string, BoundValue>> {
  return JSON.parse(JSON.stringify(input)) as Record<string, Record<string, BoundValue>>
}

function defaultPlaceholderForType(type: string, index: number): string {
  if (type === 'PublicKey') return index % 2 === 0 ? PUB_OWNER : PUB_GUARDIAN
  if (type === 'Int' || type === 'Amount') return String((index + 1) * 100)
  if (type === 'Bool') return 'true'
  if (type === 'Signature') return ((index + 1) & 0xff).toString(16).padStart(2, '0').repeat(64)
  if (type.startsWith('Bytes(')) {
    const len = Number(type.slice(6, -1))
    if (len === 33) return P256_GEN_COMPRESSED
    return ((index + 1) & 0xff).toString(16).padStart(2, '0').repeat(Math.max(1, len))
  }
  return HASH_FILL
}

function encodeShareHash(payload: {
  preset?: string
  contract: string
  code: string
  bindings: Record<string, Record<string, BoundValue>>
}): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload))
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeShareHash(rawHash: string): {
  preset?: string
  contract?: string
  code: string
  bindings?: Record<string, Record<string, BoundValue>>
} | null {
  const match = rawHash.match(/code=([A-Za-z0-9_-]+)/)
  if (!match) return null
  try {
    const base64 = match[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    const text = new TextDecoder().decode(bytes)
    if (text.trimStart().startsWith('{')) {
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (typeof parsed.code === 'string') {
        return {
          ...(typeof parsed.preset === 'string' ? { preset: parsed.preset } : {}),
          ...(typeof parsed.contract === 'string' ? { contract: parsed.contract } : {}),
          code: parsed.code,
          ...(parsed.bindings && typeof parsed.bindings === 'object'
            ? { bindings: parsed.bindings as Record<string, Record<string, BoundValue>> }
            : {}),
        }
      }
    }
    return { code: text }
  } catch {
    return null
  }
}

const presetOptions = computed(() =>
  PRESETS.map((p) => ({
    value: p.id,
    label: t(p.labelKey),
  })),
)

const contractOptions = computed(() =>
  detectedContracts.value.map((c) => ({
    value: c.name,
    label: `${c.name} (${c.kind})`,
  })),
)

const editionOptions = computed(() => {
  const editions = compilerApi.value?.SUPPORTED_COMPILER_EDITIONS ?? ['2026.2', '2026.3']
  const defaultEd = compilerApi.value?.DEFAULT_COMPILER_EDITION ?? '2026.2'
  return [
    {
      value: 'auto',
      label: t('playground.controls.editionAuto', {
        edition: sourceEdition.value ?? defaultEd,
      }),
    },
    ...editions.map((ed) => ({ value: ed, label: ed })),
  ]
})

const optimizerOptions = computed(() => {
  const versions = compilerApi.value?.SUPPORTED_OPTIMIZER_VERSIONS ?? ['none', 'v1', 'v2']
  return [
    { value: 'auto', label: t('playground.controls.optimizerAuto') },
    ...versions.map((v) => ({ value: v, label: v })),
  ]
})

const activeContractSummary = computed(() =>
  detectedContracts.value.find((c) => c.name === selectedContract.value) ?? detectedContracts.value[0] ?? null,
)

const activeContractBindings = computed(() =>
  bindingsByContract.value[selectedContract.value] ?? {},
)

const walletChecksList = computed<WalletCheckItem[]>(() => {
  const sem = artifact.value?.semantics
  if (!sem) return []
  const out: WalletCheckItem[] = []
  for (const inv of sem.invariants) {
    if (inv.enforcement === 'wallet' && inv.scriptHex) {
      out.push({
        id: inv.id,
        kind: 'invariant',
        reads: inv.reads,
        scriptHex: inv.scriptHex,
        bytes: inv.scriptHex.length / 2,
      })
    }
  }
  for (const [methodName, ms] of Object.entries(sem.methods)) {
    for (const cl of ms.in) {
      if (cl.enforcement === 'wallet' && cl.scriptHex) {
        out.push({
          id: cl.id,
          kind: 'in',
          method: methodName,
          reads: cl.reads,
          scriptHex: cl.scriptHex,
          bytes: cl.scriptHex.length / 2,
        })
      }
    }
    for (const cl of ms.out) {
      if (cl.enforcement === 'wallet' && cl.scriptHex) {
        out.push({
          id: cl.id,
          kind: 'out',
          method: methodName,
          reads: cl.reads,
          scriptHex: cl.scriptHex,
          bytes: cl.scriptHex.length / 2,
        })
      }
    }
  }
  return out
})

const semanticsJsonText = computed(() => {
  if (!artifact.value?.semantics) return ''
  return JSON.stringify(artifact.value.semantics, null, 2)
})

const outputTabs = computed(() => [
  {
    value: 'diagnostics',
    label: t('playground.tabs.diagnostics'),
    badge:
      compileDiagnostics.value.length > 0
        ? compileDiagnostics.value.length
        : lintWarnings.value.length > 0
          ? lintWarnings.value.length
          : undefined,
  },
  {
    value: 'bytecode',
    label: t('playground.tabs.bytecode'),
    badge: artifact.value ? artifact.value.methods.length : undefined,
  },
  {
    value: 'semantics',
    label: t('playground.tabs.semantics'),
  },
  {
    value: 'walletChecks',
    label: t('playground.tabs.walletChecks'),
    badge: walletChecksList.value.length > 0 ? walletChecksList.value.length : undefined,
  },
])

function argMaxBytesForUi(type: string): number {
  if (type === 'Signature') return 64
  if (type === 'PublicKey' || type === 'Bytes32') return 32
  if (type === 'Int' || type === 'Amount' || type === 'Bool') return 16
  if (type.startsWith('Bytes(')) return Number(type.slice(6, -1))
  return 32
}

function runCompile() {
  const api = compilerApi.value
  if (!api) return

  isCompiling.value = true
  const fileLabel = `${selectedContract.value || 'contract'}.lotus`

  try {
    const parseSources = new api.SourceManager()
    const program = api.parseModuleSource(sourceCode.value, true, fileLabel, parseSources)

    sourceEdition.value = program.edition
    sourceOptimizer.value = program.optimizerVersion

    const contracts: ParsedContractSummary[] = []
    for (const contract of program.contracts.values()) {
      contracts.push({
        name: contract.name,
        kind: contract.kind,
        params: contract.params.map((p) => ({ name: p.name, type: p.type })),
      })
    }
    detectedContracts.value = contracts

    if (contracts.length > 0 && !contracts.some((c) => c.name === selectedContract.value)) {
      selectedContract.value = contracts[0]!.name
    }

    const active = contracts.find((c) => c.name === selectedContract.value)
    const nextBindings = cloneBindings(bindingsByContract.value)
    if (active) {
      const currentMap = nextBindings[active.name] ?? {}
      let changed = false
      for (let i = 0; i < active.params.length; i++) {
        const param = active.params[i]!
        if (!Object.hasOwn(currentMap, param.name) || currentMap[param.name] === undefined) {
          currentMap[param.name] = defaultPlaceholderForType(param.type, i)
          changed = true
        }
      }
      if (changed || !nextBindings[active.name]) {
        nextBindings[active.name] = currentMap
        bindingsByContract.value = nextBindings
      }
    }

    const compileOptions = {
      contract: selectedContract.value,
      bindings: nextBindings,
      ...(selectedEdition.value !== 'auto' && !program.edition ? { edition: selectedEdition.value } : {}),
      ...(selectedOptimizer.value !== 'auto' && !program.optimizerVersion
        ? { optimizerVersion: selectedOptimizer.value }
        : {}),
    }

    const compiled = api.compileContract(sourceCode.value, compileOptions, fileLabel)

    let verification: { ok: boolean; message?: string } = { ok: true }
    try {
      api.verifyArtifactSource(compiled)
    } catch (verifyErr) {
      verification = {
        ok: false,
        message: verifyErr instanceof Error ? verifyErr.message : String(verifyErr),
      }
    }

    const lints = api.lintContract(sourceCode.value, compileOptions, fileLabel)
    const lintSources = new api.SourceManager()
    lintSources.add(fileLabel, sourceCode.value)

    const cuEntries: Record<string, string> = {}
    for (const m of compiled.methods) {
      const argSizes = m.args.map((a) => argMaxBytesForUi(a.type))
      if (m.invocation === 'mint') argSizes.push(16)
      const cu = api.staticInvocationCu(api.unhex(m.scriptHex), argSizes, 256, 256)
      cuEntries[m.name] = cu.toString()
    }

    artifact.value = compiled
    verifyStatus.value = verification
    lintWarnings.value = lints
    compileDiagnostics.value = []
    diagnosticJsonItems.value = lints.map((d) => api.diagnosticToJson(d, lintSources))
    clangDiagnosticsText.value =
      lints.length > 0 ? api.renderDiagnostics(lints, lintSources, { color: false }) : ''
    semanticsHash.value = compiled.semantics ? api.computeSemanticsHash(compiled.semantics) : null
    methodCuMap.value = cuEntries
  } catch (err) {
    const { diagnostics, sources } = api.errorDiagnostics(err, fileLabel)
    if (!sources.get(fileLabel)) {
      sources.add(fileLabel, sourceCode.value)
    }
    artifact.value = null
    verifyStatus.value = null
    lintWarnings.value = []
    compileDiagnostics.value = diagnostics
    diagnosticJsonItems.value = diagnostics.map((d) => api.diagnosticToJson(d, sources))
    clangDiagnosticsText.value = api.renderDiagnostics(diagnostics, sources, { color: false })
    semanticsHash.value = null
    methodCuMap.value = {}
  } finally {
    isCompiling.value = false
  }
}

function scheduleCompile() {
  if (!compilerApi.value) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    runCompile()
  }, 200)
}

function selectPreset(presetId: string) {
  const preset = PRESETS.find((p) => p.id === presetId)
  if (!preset) return
  selectedPresetId.value = preset.id
  sourceCode.value = preset.source
  selectedContract.value = preset.contract
  bindingsByContract.value = cloneBindings(preset.bindings)
  selectedEdition.value = 'auto'
  selectedOptimizer.value = 'auto'
  if (import.meta.client && window.location.hash) {
    history.replaceState(null, '', window.location.pathname + window.location.search)
  }
}

function resetPreset() {
  selectPreset(selectedPresetId.value)
}

function updateBinding(paramName: string, value: string) {
  const next = cloneBindings(bindingsByContract.value)
  const target = next[selectedContract.value] ?? {}
  if (value === 'true') target[paramName] = true
  else if (value === 'false') target[paramName] = false
  else target[paramName] = value
  next[selectedContract.value] = target
  bindingsByContract.value = next
}

async function copyText(text: string, key: string) {
  if (!import.meta.client) return
  try {
    await navigator.clipboard?.writeText(text)
  } catch {
    // Clipboard access may be blocked in non-HTTPS or headless contexts.
  }
  if (key === 'source') {
    sourceCopied.value = true
  } else {
    copiedFieldKey.value = key
  }
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    sourceCopied.value = false
    copiedFieldKey.value = null
  }, 1800)
}

async function shareViaUrl() {
  if (!import.meta.client) return
  const encoded = encodeShareHash({
    preset: selectedPresetId.value,
    contract: selectedContract.value,
    code: sourceCode.value,
    bindings: bindingsByContract.value,
  })
  const nextUrl = `${window.location.pathname}${window.location.search}#code=${encoded}`
  history.replaceState(null, '', nextUrl)
  try {
    await navigator.clipboard?.writeText(window.location.href)
  } catch {
    // Clipboard access may be restricted in headless contexts.
  }
  shareCopied.value = true
  if (shareTimer) clearTimeout(shareTimer)
  shareTimer = setTimeout(() => {
    shareCopied.value = false
  }, 2000)
}

watch(
  [sourceCode, selectedContract, bindingsByContract, selectedEdition, selectedOptimizer],
  () => {
    scheduleCompile()
  },
  { deep: true },
)

onMounted(async () => {
  const shared = decodeShareHash(window.location.hash)
  if (shared) {
    if (shared.preset && PRESETS.some((p) => p.id === shared.preset)) {
      selectedPresetId.value = shared.preset
    }
    sourceCode.value = shared.code
    if (shared.contract) selectedContract.value = shared.contract
    if (shared.bindings) bindingsByContract.value = cloneBindings(shared.bindings)
  }

  try {
    const mod = await import('../../../../../tools/lotus-compiler/dist/browser.js')
    compilerApi.value = mod
    compilerLoading.value = false
    runCompile()
  } catch (err) {
    compilerLoading.value = false
    compilerLoadError.value = err instanceof Error ? err.message : String(err)
  }
})

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (copyTimer) clearTimeout(copyTimer)
  if (shareTimer) clearTimeout(shareTimer)
})
</script>

<template>
  <main id="content" tabindex="-1" class="playground-page">
    <p class="playground-breadcrumb">
      <NuxtLink :to="lp('/developers/')">&larr; {{ t('playground.backToDevelopers') }}</NuxtLink>
    </p>

    <header class="playground-hero">
      <p class="playground-eyebrow">
        {{
          t('playground.eyebrow', {
            name: compilerApi?.COMPILER_NAME ?? '@givelotus/compiler',
            version: compilerApi?.COMPILER_VERSION ?? COMPILER_VERSION,
          })
        }}
      </p>
      <h1>{{ t('playground.heading') }}</h1>
      <p class="playground-lead">
        {{ t('playground.lead') }}
        <a :href="specs + 'lotus-language/'">{{ t('playground.languageSpecLink') }} &rarr;</a>
      </p>
    </header>

    <LotusCard as="section" tone="tinted" padding="compact" class="playground-toolbar">
      <div class="toolbar-controls">
        <div class="control-group">
          <span class="control-label">{{ t('playground.controls.presetLabel') }}</span>
          <LotusSelect
            :model-value="selectedPresetId"
            :options="presetOptions"
            :aria-label="t('playground.controls.presetAria')"
            @update:model-value="selectPreset"
          />
        </div>

        <div v-if="contractOptions.length > 0" class="control-group">
          <span class="control-label">{{ t('playground.controls.contractLabel') }}</span>
          <LotusSelect
            v-model="selectedContract"
            :options="contractOptions"
            :aria-label="t('playground.controls.contractAria')"
          />
        </div>

        <div class="control-group">
          <span class="control-label">{{ t('playground.controls.editionLabel') }}</span>
          <LotusSelect
            v-model="selectedEdition"
            :options="editionOptions"
            :aria-label="t('playground.controls.editionAria')"
          />
        </div>

        <div class="control-group">
          <span class="control-label">{{ t('playground.controls.optimizerLabel') }}</span>
          <LotusSelect
            v-model="selectedOptimizer"
            :options="optimizerOptions"
            :aria-label="t('playground.controls.optimizerAria')"
          />
        </div>
      </div>

      <div class="toolbar-actions">
        <LotusButton variant="secondary" @click="shareViaUrl">
          {{ shareCopied ? t('playground.controls.shareCopied') : t('playground.controls.shareButton') }}
        </LotusButton>
        <LotusButton variant="ghost" @click="resetPreset">
          {{ t('playground.controls.resetButton') }}
        </LotusButton>
      </div>
    </LotusCard>

    <div v-if="compilerLoadError" class="playground-fatal" role="alert">
      <strong>{{ t('playground.editor.compilerLoadError') }}</strong>
      <p>{{ compilerLoadError }}</p>
    </div>

    <div class="playground-workspace">
      <section class="editor-column" :aria-label="t('playground.editor.heading')">
        <LotusCard as="div" padding="compact" class="editor-card">
          <div class="panel-head">
            <h2 class="panel-title">{{ t('playground.editor.heading') }}</h2>
            <LotusButton variant="ghost" @click="copyText(sourceCode, 'source')">
              {{ sourceCopied ? t('playground.editor.copied') : t('playground.editor.copySource') }}
            </LotusButton>
          </div>

          <textarea
            v-model="sourceCode"
            class="source-editor"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            :aria-label="t('playground.editor.sourceAria')"
          />

          <div class="bindings-section">
            <h3 class="bindings-heading">{{ t('playground.editor.bindingsHeading') }}</h3>
            <p v-if="!activeContractSummary || activeContractSummary.params.length === 0" class="bindings-empty">
              {{ t('playground.editor.noBindings') }}
            </p>
            <div v-else class="bindings-grid">
              <label
                v-for="param in activeContractSummary.params"
                :key="param.name"
                class="binding-field"
              >
                <span class="binding-label">
                  <code>{{ param.name }}</code>
                  <span class="binding-type">{{ param.type }}</span>
                </span>
                <input
                  type="text"
                  class="binding-input"
                  :value="String(activeContractBindings[param.name] ?? '')"
                  :aria-label="t('playground.editor.bindingInputAria', { name: param.name, type: param.type })"
                  spellcheck="false"
                  @input="updateBinding(param.name, ($event.target as HTMLInputElement).value)"
                />
              </label>
            </div>
          </div>
        </LotusCard>
      </section>

      <section class="output-column" :aria-label="t('playground.tabs.ariaLabel')">
        <div class="status-strip" aria-live="polite">
          <span
            class="status-pill"
            :class="{
              'is-loading': isCompiling || compilerLoading,
              'is-error': compileDiagnostics.length > 0,
              'is-warning': compileDiagnostics.length === 0 && lintWarnings.length > 0,
              'is-ok': !isCompiling && compileDiagnostics.length === 0 && lintWarnings.length === 0 && artifact,
            }"
          >
            <template v-if="compilerLoading">
              {{ t('playground.editor.loadingCompiler') }}
            </template>
            <template v-else-if="isCompiling">
              {{ t('playground.status.compiling') }}
            </template>
            <template v-else-if="compileDiagnostics.length > 0">
              {{ t('playground.status.compileFailed', { count: compileDiagnostics.length }) }}
            </template>
            <template v-else-if="lintWarnings.length > 0">
              {{ t('playground.status.compiledWarnings', { count: lintWarnings.length }) }}
            </template>
            <template v-else>
              {{ t('playground.status.compiledClean') }}
            </template>
          </span>

          <span v-if="artifact" class="status-meta">
            {{
              t('playground.status.summaryMeta', {
                edition: artifact.compiler.edition,
                optimizer: artifact.compiler.optimizerVersion,
                methods: artifact.methods.length,
              })
            }}
          </span>
        </div>

        <LotusCard as="div" padding="compact" class="output-card">
          <LotusTabs
            v-model="activeTab"
            :items="outputTabs"
            :aria-label="t('playground.tabs.ariaLabel')"
          >
            <template #tab-diagnostics>
              <div class="tab-panel">
                <div
                  v-if="!compilerLoading && compileDiagnostics.length === 0 && lintWarnings.length === 0 && artifact"
                  class="banner banner-ok"
                >
                  <strong>{{ t('playground.diagnosticsTab.cleanTitle') }}</strong>
                  <p>{{ t('playground.diagnosticsTab.cleanBody') }}</p>
                </div>

                <div v-if="verifyStatus" class="banner" :class="verifyStatus.ok ? 'banner-verify' : 'banner-error'">
                  <strong>{{ t('playground.diagnosticsTab.verifyTitle') }}</strong>
                  <p v-if="verifyStatus.ok">{{ t('playground.diagnosticsTab.verifyPassed') }}</p>
                  <p v-else>{{ t('playground.diagnosticsTab.verifyFailed', { message: verifyStatus.message ?? '' }) }}</p>
                </div>

                <div v-if="clangDiagnosticsText" class="clang-block">
                  <h3 class="sub-heading">{{ t('playground.diagnosticsTab.clangOutput') }}</h3>
                  <pre class="code-pre"><code>{{ clangDiagnosticsText }}</code></pre>
                </div>

                <div v-if="diagnosticJsonItems.length > 0" class="diag-list">
                  <article
                    v-for="(diag, index) in diagnosticJsonItems"
                    :key="`${diag.code}-${index}`"
                    class="diag-item"
                    :class="`diag-${diag.severity}`"
                  >
                    <div class="diag-head">
                      <span class="diag-code">{{ diag.code }}</span>
                      <span v-if="diag.primary?.line" class="diag-loc">
                        {{ diag.primary.file }}:{{ diag.primary.line }}:{{ diag.primary.column ?? 1 }}
                      </span>
                    </div>
                    <p class="diag-message">{{ diag.message }}</p>
                    <p v-if="diag.help" class="diag-extra">
                      <strong>{{ t('playground.diagnosticsTab.helpLabel') }}:</strong> {{ diag.help }}
                    </p>
                    <ul v-if="diag.notes.length > 0" class="diag-notes">
                      <li v-for="(note, nIdx) in diag.notes" :key="nIdx">{{ note }}</li>
                    </ul>
                  </article>
                </div>
              </div>
            </template>

            <template #tab-bytecode>
              <div class="tab-panel">
                <p v-if="!artifact" class="empty-note">
                  {{ t('playground.bytecodeTab.unavailable') }}
                </p>
                <template v-else>
                  <div class="metric-grid">
                    <div class="metric-box metric-wide">
                      <div class="metric-top">
                        <span class="metric-label">{{ t('playground.bytecodeTab.policyRoot') }}</span>
                        <button
                          type="button"
                          class="mini-copy"
                          @click="copyText(artifact.policy.root, 'policy-root')"
                        >
                          {{ copiedFieldKey === 'policy-root' ? t('playground.editor.copied') : t('playground.bytecodeTab.copyHex') }}
                        </button>
                      </div>
                      <code class="mono-hash">{{ artifact.policy.root }}</code>
                    </div>
                    <div class="metric-box">
                      <span class="metric-label">{{ t('playground.bytecodeTab.treeRecipe') }}</span>
                      <code class="metric-val">{{ artifact.policy.treeRecipe }}</code>
                    </div>
                    <div v-if="artifact.semantics" class="metric-box">
                      <span class="metric-label">{{ t('playground.bytecodeTab.maxCu') }}</span>
                      <code class="metric-val">{{ artifact.semantics.staticChecks.maxCu }} cu</code>
                    </div>
                    <div v-if="artifact.semantics" class="metric-box">
                      <span class="metric-label">{{ t('playground.bytecodeTab.maxBytes') }}</span>
                      <code class="metric-val">{{ artifact.semantics.staticChecks.maxScriptBytes }} B</code>
                    </div>
                    <div v-if="artifact.semantics" class="metric-box">
                      <span class="metric-label">{{ t('playground.bytecodeTab.maxStack') }}</span>
                      <code class="metric-val">{{ artifact.semantics.staticChecks.maxStackItems }}</code>
                    </div>
                  </div>

                  <template v-if="artifact.implements && artifact.implements.length > 0">
                    <h3 class="sub-heading">{{ t('playground.bytecodeTab.interfacesHeading') }}</h3>
                    <div class="method-list">
                      <article
                        v-for="iface in artifact.implements"
                        :key="`${iface.id}:${iface.digest}`"
                        class="method-card"
                      >
                        <div class="method-head">
                          <div class="method-title-row">
                            <h4 class="method-name">{{ iface.name }}</h4>
                            <span class="badge badge-accent">{{ iface.id || t('playground.bytecodeTab.localInterface') }}</span>
                          </div>
                        </div>
                        <dl class="method-meta">
                          <dt>{{ t('playground.bytecodeTab.interfaceDigest') }}</dt>
                          <dd>
                            <div class="metric-top">
                              <code class="mono-hash">{{ iface.digest }}</code>
                              <button
                                type="button"
                                class="mini-copy"
                                @click="copyText(iface.digest, `iface-${iface.name}`)"
                              >
                                {{ copiedFieldKey === `iface-${iface.name}` ? t('playground.editor.copied') : t('playground.bytecodeTab.copyHex') }}
                              </button>
                            </div>
                          </dd>
                          <dt>{{ t('playground.bytecodeTab.interfaceMethods') }}</dt>
                          <dd>
                            <code>{{ iface.methods.map((m) => `${m.name}(${m.params.map((p) => `${p.name}: ${p.type}`).join(', ')})`).join(', ') }}</code>
                          </dd>
                          <template v-if="iface.stateBindings && Object.keys(iface.stateBindings).length > 0">
                            <dt>{{ t('playground.bytecodeTab.stateBindings') }}</dt>
                            <dd>
                              <code>{{
                                Object.entries(iface.stateBindings)
                                  .map(([mName, list]) => `${mName}: ${list.map((b) => `${b.param} -> ${b.state}.${b.field}`).join(', ')}`)
                                  .join('; ')
                              }}</code>
                            </dd>
                          </template>
                        </dl>
                      </article>
                    </div>
                  </template>

                  <h3 class="sub-heading">{{ t('playground.bytecodeTab.methodsHeading') }}</h3>
                  <div class="method-list">
                    <article v-for="method in artifact.methods" :key="method.name" class="method-card">
                      <div class="method-head">
                        <div class="method-title-row">
                          <h4 class="method-name">{{ method.name }}()</h4>
                          <span class="badge badge-neutral">{{ method.invocation }}</span>
                        </div>
                        <div class="method-stats">
                          <span class="badge badge-accent">{{ t('playground.bytecodeTab.staticCu', { cu: methodCuMap[method.name] ?? '—' }) }}</span>
                          <span class="badge">{{ t('playground.bytecodeTab.bytesCount', { bytes: method.staticResources.scriptBytes }) }}</span>
                          <span class="badge">{{ t('playground.bytecodeTab.opcodesCount', { count: method.staticResources.opcodes }) }}</span>
                          <span class="badge">{{ t('playground.bytecodeTab.stackCount', { count: method.staticResources.maxStackItems }) }}</span>
                          <span class="badge">{{ t('playground.bytecodeTab.sigsCount', { count: method.staticResources.dynamicSignatureChecks }) }}</span>
                        </div>
                      </div>

                      <dl class="method-meta">
                        <dt>{{ t('playground.bytecodeTab.arguments') }}</dt>
                        <dd>
                          <template v-if="method.args.length === 0">{{ t('playground.bytecodeTab.noArgs') }}</template>
                          <code v-else>{{ method.args.map((a) => `${a.name}: ${a.type}`).join(', ') }}</code>
                        </dd>
                        <dt>{{ t('playground.bytecodeTab.methodLeaf') }}</dt>
                        <dd><code class="mono-hash">{{ method.leaf }}</code></dd>
                        <dt>{{ t('playground.bytecodeTab.merkleProof') }}</dt>
                        <dd>
                          <span v-if="method.proof.length === 0" class="muted-text">{{ t('playground.bytecodeTab.emptyProof') }}</span>
                          <code v-else class="mono-hash">{{ method.proof.join(', ') }}</code>
                        </dd>
                      </dl>

                      <div class="hex-box">
                        <div class="metric-top">
                          <span class="metric-label">{{ t('playground.bytecodeTab.scriptHex') }}</span>
                          <button
                            type="button"
                            class="mini-copy"
                            @click="copyText(method.scriptHex, `script-${method.name}`)"
                          >
                            {{ copiedFieldKey === `script-${method.name}` ? t('playground.editor.copied') : t('playground.bytecodeTab.copyHex') }}
                          </button>
                        </div>
                        <pre class="code-pre hex-pre"><code>{{ method.scriptHex }}</code></pre>
                      </div>
                    </article>
                  </div>
                </template>
              </div>
            </template>

            <template #tab-semantics>
              <div class="tab-panel">
                <p v-if="!artifact" class="empty-note">
                  {{ t('playground.semanticsTab.unavailable') }}
                </p>
                <div v-else-if="!artifact.semantics" class="banner banner-neutral">
                  <strong>{{ t('playground.semanticsTab.emptyTitle') }}</strong>
                  <p>{{ t('playground.semanticsTab.emptyBody') }}</p>
                </div>
                <template v-else>
                  <div class="metric-grid">
                    <div class="metric-box">
                      <span class="metric-label">{{ t('playground.semanticsTab.schemaLabel') }}</span>
                      <code class="metric-val">{{ artifact.semantics.schema }}</code>
                    </div>
                    <div class="metric-box metric-wide">
                      <div class="metric-top">
                        <span class="metric-label">{{ t('playground.semanticsTab.semanticsHash') }}</span>
                        <button
                          type="button"
                          class="mini-copy"
                          @click="copyText(semanticsHash ?? '', 'sem-hash')"
                        >
                          {{ copiedFieldKey === 'sem-hash' ? t('playground.editor.copied') : t('playground.bytecodeTab.copyHex') }}
                        </button>
                      </div>
                      <code class="mono-hash">{{ semanticsHash }}</code>
                    </div>
                  </div>

                  <div v-if="artifact.semantics.assumptions.length > 0" class="assumptions-box">
                    <h3 class="sub-heading">
                      {{ t('playground.semanticsTab.assumptions', { count: artifact.semantics.assumptions.length }) }}
                    </h3>
                    <ul class="assumptions-list">
                      <li v-for="(entry, idx) in artifact.semantics.assumptions" :key="idx">
                        <code>{{ entry.key }} = {{ entry.value }}</code>
                        <span v-if="entry.note" class="assumption-note"> — {{ entry.note }}</span>
                      </li>
                    </ul>
                  </div>

                  <div class="json-header">
                    <h3 class="sub-heading">lotus/contract-semantics/1</h3>
                    <button
                      type="button"
                      class="mini-copy"
                      @click="copyText(semanticsJsonText, 'sem-json')"
                    >
                      {{ copiedFieldKey === 'sem-json' ? t('playground.editor.copied') : t('playground.semanticsTab.copyJson') }}
                    </button>
                  </div>
                  <pre class="code-pre json-pre"><code>{{ semanticsJsonText }}</code></pre>
                </template>
              </div>
            </template>

            <template #tab-walletChecks>
              <div class="tab-panel">
                <p v-if="!artifact" class="empty-note">
                  {{ t('playground.walletChecksTab.unavailable') }}
                </p>
                <template v-else>
                  <div class="banner banner-ok">
                    <strong>{{ t('playground.walletChecksTab.proofBannerTitle') }}</strong>
                    <p>{{ t('playground.walletChecksTab.proofBannerBody') }}</p>
                  </div>

                  <div v-if="walletChecksList.length === 0" class="banner banner-neutral">
                    <strong>{{ t('playground.walletChecksTab.emptyTitle') }}</strong>
                    <p>{{ t('playground.walletChecksTab.emptyBody') }}</p>
                  </div>

                  <div v-else class="wallet-list">
                    <article v-for="item in walletChecksList" :key="item.id" class="method-card">
                      <div class="method-head">
                        <div class="method-title-row">
                          <code class="wallet-id">{{ item.id }}</code>
                          <span class="badge badge-accent">
                            {{
                              item.kind === 'invariant'
                                ? t('playground.walletChecksTab.clauseKindInvariant')
                                : item.kind === 'in'
                                  ? t('playground.walletChecksTab.clauseKindIn')
                                  : t('playground.walletChecksTab.clauseKindOut')
                            }}
                          </span>
                        </div>
                        <span class="badge">{{ t('playground.walletChecksTab.bytesLabel', { bytes: item.bytes }) }}</span>
                      </div>

                      <p v-if="item.reads.length > 0" class="reads-line">
                        <strong>{{ t('playground.walletChecksTab.readsLabel') }}:</strong>
                        <code>{{ item.reads.join(', ') }}</code>
                      </p>

                      <div class="hex-box">
                        <div class="metric-top">
                          <span class="metric-label">{{ t('playground.walletChecksTab.scriptHexLabel') }}</span>
                          <button
                            type="button"
                            class="mini-copy"
                            @click="copyText(item.scriptHex, `wallet-${item.id}`)"
                          >
                            {{ copiedFieldKey === `wallet-${item.id}` ? t('playground.editor.copied') : t('playground.bytecodeTab.copyHex') }}
                          </button>
                        </div>
                        <pre class="code-pre hex-pre"><code>{{ item.scriptHex }}</code></pre>
                      </div>
                    </article>
                  </div>
                </template>
              </div>
            </template>
          </LotusTabs>
        </LotusCard>
      </section>
    </div>
  </main>
</template>

<style scoped>
.playground-page {
  width: min(92%, 78rem);
  margin: clamp(1.8rem, 4vw, 3.2rem) auto 5rem;
}

.playground-breadcrumb {
  margin: 0 0 0.85rem;
  font-size: 0.95rem;
}

.playground-hero {
  margin-bottom: 1.5rem;
}

.playground-eyebrow {
  margin: 0 0 0.4rem;
  font-size: 0.85rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--purple);
}

.playground-hero h1 {
  font-size: clamp(2.1rem, 4vw, 3.25rem);
  margin-bottom: 0.7rem;
}

.playground-lead {
  max-width: 66ch;
  font-size: 1.08rem;
  line-height: 1.55;
  margin: 0;
}

.playground-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1.25rem;
}

.toolbar-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.85rem 1rem;
  min-width: 0;
}

.control-group {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.control-label {
  font-size: 0.78rem;
  font-weight: 700;
  color: #4d3e52;
}

.toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}

@media (min-width: 1120px) {
  .playground-toolbar,
  .toolbar-controls {
    flex-wrap: nowrap;
  }

  .control-group {
    min-width: 0;
  }

  .toolbar-actions {
    flex-shrink: 0;
    flex-wrap: nowrap;
  }
}

.playground-loading,
.playground-fatal {
  padding: 1rem 1.15rem;
  border-radius: 0.75rem;
  margin-bottom: 1.25rem;
  border: 1px solid #d9c0e0;
  background: #faf6fb;
}

.playground-fatal {
  border-color: #e4b4b4;
  background: #fef2f2;
  color: #7f1d1d;
}

.playground-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 1.25rem;
  align-items: start;
}

.editor-column,
.output-column {
  min-width: 0;
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.panel-title {
  margin: 0;
  font-size: 1.18rem;
  letter-spacing: -0.02em;
}

.source-editor {
  width: 100%;
  min-height: 29rem;
  padding: 1rem 1.1rem;
  border-radius: 0.65rem;
  border: 1px solid #352c39;
  background: #221c25;
  color: #f8f2fa;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.86rem;
  line-height: 1.55;
  resize: vertical;
  tab-size: 4;
}

.source-editor:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

.bindings-section {
  margin-top: 1rem;
  padding-top: 0.9rem;
  border-top: 1px solid #e4d7e7;
}

.bindings-heading {
  margin: 0 0 0.6rem;
  font-size: 1rem;
  letter-spacing: -0.01em;
}

.bindings-empty {
  margin: 0;
  font-size: 0.9rem;
  color: #5b4b61;
}

.bindings-grid {
  display: grid;
  gap: 0.65rem;
}

.binding-field {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
}

.binding-label {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.82rem;
}

.binding-type {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #6b0080;
  font-weight: 600;
}

.binding-input {
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 0.5rem 0.65rem;
  border-radius: 0.45rem;
  border: 1px solid #d5c7da;
  background: #ffffff;
  color: #221c25;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.82rem;
}

.output-card :deep([role="tab"]) {
  min-height: 40px;
}

.binding-input:focus-visible {
  outline: 2px solid #1768a1;
  outline-offset: 1px;
}

.status-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.85rem;
  margin-bottom: 0.75rem;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.28rem 0.75rem;
  border-radius: 999px;
  font-size: 0.84rem;
  font-weight: 700;
  background: #f2eaf5;
  color: #4d3e52;
}

.status-pill.is-ok {
  background: #e7f6ee;
  color: #165b38;
}

.status-pill.is-warning {
  background: #fef3c7;
  color: #92400e;
}

.status-pill.is-error {
  background: #fee2e2;
  color: #991b1b;
}

.status-meta {
  font-size: 0.85rem;
  color: #4d3e52;
}

.tab-panel {
  display: grid;
  gap: 0.9rem;
  min-width: 0;
}

.banner {
  padding: 0.8rem 0.95rem;
  border-radius: 0.65rem;
  border: 1px solid #e4d7e7;
  font-size: 0.92rem;
}

.banner p {
  margin: 0.3rem 0 0;
}

.banner-ok {
  background: #eef9f2;
  border-color: #bde5cd;
  color: #165b38;
}

.banner-verify {
  background: #faf6fb;
  border-color: #decce2;
  color: #3a2740;
}

.banner-error {
  background: #fef2f2;
  border-color: #fecaca;
  color: #991b1b;
}

.banner-neutral {
  background: #faf6fb;
  border-color: #e4d7e7;
  color: #3a2740;
}

.sub-heading {
  margin: 0;
  font-size: 0.98rem;
  letter-spacing: -0.01em;
}

.code-pre {
  margin: 0;
  max-width: 100%;
  padding: 0.8rem 0.95rem;
  border-radius: 0.55rem;
  background: #221c25;
  color: #f8f2fa;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8rem;
  line-height: 1.5;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.hex-pre code {
  word-break: break-all;
  white-space: pre-wrap;
}

.json-pre {
  max-height: 28rem;
  overflow-y: auto;
}

.diag-list,
.method-list,
.wallet-list {
  display: grid;
  gap: 0.75rem;
  min-width: 0;
}

.diag-item,
.method-card {
  padding: 0.85rem 0.95rem;
  border-radius: 0.65rem;
  border: 1px solid #e4d7e7;
  background: #ffffff;
  min-width: 0;
}

.diag-error {
  border-color: #f5bcbc;
  background: #fff8f8;
}

.diag-warning {
  border-color: #f5d896;
  background: #fffdf5;
}

.diag-head,
.method-head,
.json-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem 0.75rem;
}

.diag-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.82rem;
  font-weight: 700;
  color: #6b0080;
}

.diag-loc {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8rem;
  color: #5b4b61;
}

.diag-message {
  margin: 0.35rem 0 0;
  font-size: 0.92rem;
}

.diag-extra {
  margin: 0.35rem 0 0;
  font-size: 0.86rem;
  color: #4d3e52;
}

.diag-notes {
  margin: 0.35rem 0 0;
  padding-left: 1.2rem;
  font-size: 0.85rem;
  color: #4d3e52;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.6rem;
  min-width: 0;
}

.metric-box {
  padding: 0.65rem 0.75rem;
  border-radius: 0.55rem;
  border: 1px solid #e4d7e7;
  background: #faf6fb;
  min-width: 0;
}

.metric-wide {
  grid-column: 1 / -1;
}

.metric-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}

.metric-label {
  display: block;
  font-size: 0.76rem;
  font-weight: 700;
  color: #5b4b61;
}

.metric-val,
.mono-hash {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.82rem;
  word-break: break-all;
}

.mini-copy {
  padding: 0.2rem 0.55rem;
  border-radius: 999px;
  border: 1px solid #d5c7da;
  background: #ffffff;
  color: #6b0080;
  font: inherit;
  font-size: 0.76rem;
  font-weight: 700;
  cursor: pointer;
}

.mini-copy:hover {
  background: #f6edf8;
}

.method-title-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
}

.method-name {
  margin: 0;
  font-size: 1.05rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.method-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 0.14rem 0.5rem;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
  border: 1px solid #e4d7e7;
  background: #faf6fb;
  color: #3a2740;
}

.badge-accent {
  background: #f4e6f8;
  border-color: #decce2;
  color: #6b0080;
}

.badge-neutral {
  background: #f3f1f5;
}

.method-meta {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.35rem 0.75rem;
  margin: 0.65rem 0;
  font-size: 0.84rem;
}

.method-meta dt {
  font-weight: 700;
  color: #4d3e52;
}

.method-meta dd {
  margin: 0;
  min-width: 0;
}

.hex-box {
  margin-top: 0.55rem;
}

.assumptions-list {
  margin: 0.45rem 0 0;
  padding-left: 1.2rem;
  font-size: 0.88rem;
}

.assumption-note {
  color: #5b4b61;
}

.wallet-id {
  font-weight: 700;
  color: #221c25;
}

.reads-line {
  margin: 0.45rem 0;
  font-size: 0.85rem;
}

.empty-note,
.muted-text {
  margin: 0;
  font-size: 0.9rem;
  color: #5b4b61;
}

@media (max-width: 62rem) {
  .playground-workspace {
    grid-template-columns: 1fr;
  }

  .source-editor {
    min-height: 20rem;
  }
}
</style>
