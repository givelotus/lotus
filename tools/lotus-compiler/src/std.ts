/**
 * 95/5 Canonical Standard Contract Library for Lotus (`@givelotus/compiler/std`).
 *
 * Pre-distributed, pragma-pinned standard templates with deterministic MAST BranchRoots
 * and human-readable wallet/exchange intent metadata.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { concat, cs, hex, unhex } from './compiler.js';
import { compileContract, lintContract, type BoundValue, type ContractArtifact } from './generic.js';
import type { Diagnostic } from './diagnostics.js';

const STD_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'std');

export type StandardContractCategory = 'tokens' | 'nft' | 'custody' | 'defi';

export type StandardContractSpec = {
  readonly id: string;
  readonly contract: string;
  readonly kind: 'contract' | 'token';
  readonly category: StandardContractCategory;
  readonly file: string;
  readonly summary: string;
  readonly walletBadge: string;
  /** Human-readable method action templates for wallet signing prompts. */
  readonly actions: Readonly<Record<string, string>>;
  /** For zero-parameter universal templates, the fixed well-known MAST BranchRoot. */
  readonly universalRoot?: string;
  /**
   * Shared std helper files (pure `function`s) appended to this contract's source. Std contracts
   * compile and verify as one source text (`compileContract`, `createSpendBundle`); a package
   * import would need a `lotus.toml`, a lock and `compilePackage`, and would change every std
   * artifact's source record.
   */
  readonly helpers?: readonly string[];
};

/** Universal BranchRoot of StandardTransferRules (zero-parameter, zero-freeze, zero-tax). */
export const UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT =
  '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32';

export {
  deriveCanonicalControllerRoot,
  findAuthorityControllerOutput,
  readAmmPoolOutputs,
  verifyAuthorityControllerCoin,
  verifyAuthorityGenesis,
  verifyCanonicalControllerRoot,
  type AuthorityControllerCoinCheckParams,
  type AuthorityGenesisCheckParams,
  type AuthorityGenesisCheckResult,
  type AuthorityGenesisInput,
  type AuthorityGenesisOutput,
  type CanonicalControllerSpec,
  type FindAuthorityControllerParams,
  type FindAuthorityControllerResult,
  type ReadAmmPoolOutputsParams,
  type ReadAmmPoolOutputsResult,
} from './genesis-check.js';

export const STANDARD_CONTRACTS: readonly StandardContractSpec[] = Object.freeze<StandardContractSpec[]>([
  // Fungible Tokens
  {
    id: 'std/tokens/authority-token',
    contract: 'AuthorityToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/authority-token.lotus',
    summary: 'One-shot singleton authority token (value == 1) bound to a creator seed outpoint.',
    walletBadge: 'Singleton Authority Token',
    actions: { genesis: 'Mint the singleton authority coin (value = 1) once from the seed outpoint' },
  },
  {
    id: 'std/tokens/standard-transfer-rules',
    contract: 'StandardTransferRules',
    kind: 'contract',
    category: 'tokens',
    file: 'tokens/standard-transfer-rules.lotus',
    summary: 'Universal zero-freeze, zero-blacklist, zero-tax token transfer rules.',
    walletBadge: 'Standard Token · No Freeze Controls (Verified on-chain)',
    actions: { transfer: 'Transfer token while preserving standard no-freeze transfer rules' },
    universalRoot: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  },
  {
    id: 'std/tokens/fixed-supply-token',
    contract: 'FixedSupplyToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/fixed-supply-token.lotus',
    summary: 'One-shot fixed-supply fungible token bound to a single creator seed outpoint.',
    walletBadge: 'Fixed Supply · One-Shot Genesis Mint',
    actions: { issue: 'Mint the full fixed supply once by spending the genesis seed coin' },
  },
  {
    id: 'std/tokens/supply-controller',
    contract: 'SupplyController',
    kind: 'contract',
    category: 'tokens',
    file: 'tokens/capped-supply-token.lotus',
    helpers: ['tokens/state-continuation.lotus'],
    summary: 'HAS_STATE capped-supply mint controller carrying the singleton authority token.',
    walletBadge: 'Capped Supply Controller',
    actions: {
      mint: 'Authorize minting up to max_supply and advance stateful issued counter',
      lock_mint: 'Permanently lock future token minting (irreversible)',
    },
  },
  {
    id: 'std/tokens/capped-supply-token',
    contract: 'CappedSupplyToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/capped-supply-token.lotus',
    summary: 'Capped-supply fungible token gated by spending its singleton authority token.',
    walletBadge: 'Capped Supply Token',
    actions: { issue: 'Mint new tokens authorized by the singleton authority coin' },
  },
  {
    id: 'std/tokens/voucher-mint-token',
    contract: 'VoucherMintToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/voucher-mint-token.lotus',
    summary: 'Outpoint-bound signed voucher mint token (parallel single-use mint codes).',
    walletBadge: 'Issuer-Authorized Voucher Token',
    actions: { mint_with_voucher: 'Mint tokens using an issuer-signed outpoint-bound voucher' },
  },
  {
    id: 'std/tokens/lrc20',
    contract: 'MetadataFungibleToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/lrc20.lotus',
    summary: 'Standard LRC-20 fungible token with immutable BLAKE3 metadata commitment.',
    walletBadge: 'LRC-20 Fungible Token (Verified Metadata)',
    actions: { issue: 'Mint LRC-20 tokens committed to canonical metadata hash' },
  },
  {
    id: 'std/tokens/stateful-token-rules',
    contract: 'StatefulTokenRules',
    kind: 'contract',
    category: 'tokens',
    file: 'tokens/stateful-token-merge.lotus',
    summary: 'Stateful token rules supporting transfer, 1-to-2 split, and 2-to-1 UTXO merge.',
    walletBadge: 'Stateful Fungible Token (Split & Merge)',
    actions: {
      transfer: 'Transfer stateful token preserving state commitment',
      split: 'Split stateful token conserving value and additive weight',
      merge: 'Merge two stateful token UTXOs summing weight and preserving max lock',
    },
  },
  {
    id: 'std/tokens/stateful-token',
    contract: 'StatefulToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/stateful-token-merge.lotus',
    summary: 'Mint tree for StatefulTokenRules initializing per-UTXO TokenState.',
    walletBadge: 'Stateful Fungible Token Mint',
    actions: { issue: 'Mint stateful tokens with initial weight and lock height' },
  },
  {
    id: 'std/tokens/upgradable-rules',
    contract: 'UpgradableRules',
    kind: 'contract',
    category: 'tokens',
    file: 'tokens/upgradable-token-rules.lotus',
    summary: 'In-place upgradable token rules migrated asynchronously via governance checkdatasig.',
    walletBadge: 'Upgradable Token Rules (Governance Migration)',
    actions: {
      transfer: 'Transfer token preserving current rules contract',
      upgrade_contract: 'Migrate token UTXOs in-place to governance-signed new rules root',
    },
  },
  {
    id: 'std/tokens/upgradable-token',
    contract: 'UpgradableToken',
    kind: 'token',
    category: 'tokens',
    file: 'tokens/upgradable-token-rules.lotus',
    summary: 'Mint tree for in-place upgradable tokens bound to initial_rules.',
    walletBadge: 'Upgradable Token Mint',
    actions: { issue: 'Mint tokens bound to the initial upgradable rules contract' },
  },
  // NFTs & Collections
  {
    id: 'std/nft/unique-nft',
    contract: 'UniqueNFT',
    kind: 'token',
    category: 'nft',
    file: 'nft/unique-nft.lotus',
    summary: 'Unique 1-of-1 NFT with immutable metadata commitment hash.',
    walletBadge: 'Unique 1-of-1 NFT',
    actions: { mint: 'Mint unique 1-of-1 NFT with committed metadata hash' },
  },
  {
    id: 'std/nft/collection-authority',
    contract: 'NFTCollectionAuthority',
    kind: 'contract',
    category: 'nft',
    file: 'nft/nft-collection.lotus',
    helpers: ['tokens/state-continuation.lotus'],
    summary: 'HAS_STATE bounded NFT collection authority carrying the singleton authority token.',
    walletBadge: 'NFT Collection Authority',
    actions: { mint_next: 'Authorize minting the next NFT in the collection' },
  },
  {
    id: 'std/nft/collection-mint',
    contract: 'NFTCollectionMint',
    kind: 'token',
    category: 'nft',
    file: 'nft/nft-collection.lotus',
    summary: 'NFT collection token mint enforcing value == 1 per item and singleton authority.',
    walletBadge: 'NFT Collection Item',
    actions: { mint_item: 'Mint a single collection NFT (value = 1)' },
  },
  {
    id: 'std/nft/royalty-transfer-rules',
    contract: 'RoyaltyTransferRules',
    kind: 'contract',
    category: 'nft',
    file: 'nft/royalty-transfer-rules.lotus',
    summary: 'Royalty-bearing transfer rules requiring creator royalty output or exemption sig.',
    walletBadge: 'Royalty Transfer Rules (Non-Standard)',
    actions: {
      transfer_with_royalty: 'Transfer token while paying creator royalty in XPI',
      creator_exempt_transfer: 'Transfer token with creator royalty exemption signature',
    },
  },
  // Core Money, Custody & Escrow
  {
    id: 'std/custody/single-owner-wallet',
    contract: 'SingleOwnerWallet',
    kind: 'contract',
    category: 'custody',
    file: 'custody/single-owner-wallet.lotus',
    summary: 'Standard single-key BIP-340 Schnorr wallet branch.',
    walletBadge: 'Single-Owner Wallet',
    actions: { spend: 'Spend coins with owner signature' },
  },
  {
    id: 'std/custody/multisig-2of3',
    contract: 'Multisig2of3',
    kind: 'contract',
    category: 'custody',
    file: 'custody/multisig-2of3.lotus',
    summary: '2-of-3 threshold Schnorr multisig; a signer may abstain with an empty slot.',
    walletBadge: '2-of-3 Multisig',
    actions: { spend: 'Spend coins with at least 2 of 3 signer signatures' },
  },
  {
    id: 'std/custody/vault-with-recovery',
    contract: 'VaultWithRecovery',
    kind: 'contract',
    category: 'custody',
    file: 'custody/vault-with-recovery.lotus',
    summary: 'Owner spend with time-locked guardian recovery.',
    walletBadge: 'Recovery Vault',
    actions: {
      spend: 'Spend vault coins with owner signature',
      recover: 'Recover vault coins with guardian signature after lock height',
    },
  },
  {
    id: 'std/custody/htlc',
    contract: 'HTLC',
    kind: 'contract',
    category: 'custody',
    file: 'custody/htlc.lotus',
    summary: 'Hash Time-Locked Contract for trustless cross-chain atomic swaps.',
    walletBadge: 'Atomic Swap HTLC',
    actions: {
      claim: 'Claim HTLC coins by revealing the 32-byte SHA-256 preimage with recipient signature',
      refund: 'Refund HTLC coins after the refund time with refund signature',
    },
  },
  {
    id: 'std/custody/arbiter-escrow',
    contract: 'ArbiterEscrow',
    kind: 'contract',
    category: 'custody',
    file: 'custody/arbiter-escrow.lotus',
    summary: '2-of-3 buyer/seller/arbiter escrow with timeout refund.',
    walletBadge: 'Arbiter Escrow',
    actions: {
      release: 'Release escrow with buyer and seller signatures',
      arbitrate: 'Resolve escrow dispute with arbiter and one party signature',
      timeout_refund: 'Refund buyer after escrow timeout height',
    },
  },
  // DeFi Primitives
  {
    id: 'std/defi/indexed-limit-order',
    contract: 'IndexedLimitOrder',
    kind: 'contract',
    category: 'defi',
    file: 'defi/indexed-limit-order.lotus',
    helpers: ['tokens/token-output.lotus'],
    summary: '0x-style partial-fill limit order with indexed injective payouts.',
    walletBadge: 'Partial-Fill Limit Order',
    actions: {
      fill: 'Fill limit order (full or partial) paying maker at output 2*i',
      cancel: 'Cancel open limit order and reclaim remaining funds',
    },
  },
  {
    id: 'std/defi/amm-reserve',
    contract: 'AmmReserve',
    kind: 'contract',
    category: 'defi',
    file: 'defi/amm-reserve.lotus',
    summary: 'AMM reserve custody branch authorizing spends only alongside the pool authority coin.',
    walletBadge: 'AMM Pool Reserve',
    actions: { authorize: 'Authorize spending AMM reserve coin alongside the pool authority coin' },
  },
  {
    id: 'std/defi/amm-lp-token',
    contract: 'AmmLpToken',
    kind: 'token',
    category: 'defi',
    file: 'defi/amm-lp-token.lotus',
    summary: 'AMM LP share token minting only alongside the pool authority coin.',
    walletBadge: 'AMM LP Token',
    actions: { issue: 'Mint AMM liquidity provider shares authorized by the pool authority coin' },
  },
  {
    id: 'std/defi/amm-pool-v2',
    contract: 'AmmPoolV2',
    kind: 'contract',
    category: 'defi',
    file: 'defi/amm-pool-v2.lotus',
    helpers: ['tokens/token-output.lotus', 'tokens/state-continuation.lotus'],
    summary: 'Acyclic constant-product AMM using ENFORCEOUTPUT state continuation, MUL128_WIDE, and SQRT.',
    walletBadge: 'Constant-Product AMM (Zero Admin Keys)',
    actions: {
      first_deposit: 'Initialize AMM pool reserves and mint initial LP shares',
      swap_0_for_1: 'Swap asset 0 for asset 1 preserving 256-bit constant-product invariant',
      swap_1_for_0: 'Swap asset 1 for asset 0 preserving 256-bit constant-product invariant',
      add_liquidity: 'Deposit both assets proportionally to mint AMM LP shares',
      remove_liquidity: 'Burn AMM LP shares to withdraw proportional pool reserves',
    },
  },
]);

export function getStandardContract(id: string): StandardContractSpec | undefined {
  return STANDARD_CONTRACTS.find(spec => spec.id === id);
}

export function readStandardContractSource(id: string): string {
  const spec = getStandardContract(id);
  if (!spec) throw new Error(`unknown standard contract ${id}`);
  return [spec.file, ...(spec.helpers ?? [])].map(file => readFileSync(join(STD_ROOT, file), 'utf8')).join('');
}

export type StandardInterfaceSpec = {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
};

export const STANDARD_INTERFACES: readonly StandardInterfaceSpec[] = Object.freeze<StandardInterfaceSpec[]>([
  {
    id: 'lotus/interface/lrc20-transfer-rules/1',
    name: 'LRC20TransferRules',
    summary: 'Standard fungible token Send with 0-argument transfer-rules witness.',
  },
  {
    id: 'lotus/interface/inline-stateful-transfer-rules/1',
    name: 'InlineStatefulTransferRules',
    summary: 'Stateful token Send auto-populating transfer witness args from decoded inline state via stateBindings.',
  },
  {
    id: 'lotus/interface/royalty-transfer-rules/1',
    name: 'RoyaltyTransferRules',
    summary: 'Standard Send surfacing mandatory creator royalty output before signing.',
  },
]);

export function readStandardInterfacesSource(): string {
  return readFileSync(join(STD_ROOT, 'interfaces.lotus'), 'utf8');
}

export function compileStandardContract(
  id: string,
  bindings: Record<string, BoundValue> = {},
): { spec: StandardContractSpec; artifact: ContractArtifact; warnings: Diagnostic[] } {
  const spec = getStandardContract(id);
  if (!spec) throw new Error(`unknown standard contract ${id}`);
  const source = readStandardContractSource(id);
  const compileOpts = { contract: spec.contract, bindings: { [spec.contract]: bindings } };
  const artifact = compileContract(source, compileOpts, `std/${spec.file}`);
  const warnings = lintContract(source, compileOpts, `std/${spec.file}`);
  return { spec, artifact, warnings };
}

export function identifyStandardTemplate(rootHex: string): StandardContractSpec | undefined {
  const normalized = rootHex.toLowerCase();
  return STANDARD_CONTRACTS.find(spec => spec.universalRoot === normalized);
}

export type AmmPoolTemplateBindings = {
  readonly reserve_hash_prefix: string;
  readonly reserve_suffix: string;
  readonly lp_hash_prefix: string;
  readonly lp_suffix: string;
};

const BRANCH_LEAF_DOMAIN = concat(new TextEncoder().encode('Lotus/branch\0'), Uint8Array.of(0));
const PLACEHOLDER_TOKEN_ID = '00'.repeat(32);

function extractSingleTokenIdLeafSlices(id: string, bindings: Record<string, BoundValue>): {
  hashPrefix: string;
  suffix: string;
} {
  const spec = getStandardContract(id);
  if (!spec) throw new Error(`unknown standard contract ${id}`);
  const source = readStandardContractSource(id);
  const artifact = compileContract(
    source,
    { contract: spec.contract, bindings: { [spec.contract]: bindings }, includeTemplateSlots: true },
    `std/${spec.file}`,
  );
  if (artifact.methods.length !== 1) {
    throw new Error(`${id} must have exactly 1 method for single-leaf on-chain derivation`);
  }
  const method = artifact.methods[0]!;
  const slots = (method.templateSlots ?? []).filter(s => s.name === 'authority_token');
  if (slots.length !== 1) {
    throw new Error(`${id} must have exactly 1 authority_token template slot (found ${slots.length})`);
  }
  const slot = slots[0]!;
  const script = unhex(method.scriptHex);
  if (slot.byteEnd - slot.byteStart !== 33 || script[slot.byteStart] !== 0x20) {
    throw new Error(`${id} authority_token slot must be a 32-byte PUSH_32 instruction`);
  }
  const hashPrefix = concat(BRANCH_LEAF_DOMAIN, cs(script.length), script.subarray(0, slot.byteStart + 1));
  const suffix = script.subarray(slot.byteEnd);
  return { hashPrefix: hex(hashPrefix), suffix: hex(suffix) };
}

/**
 * Derive the canonical `AmmReserve` and `AmmLpToken` leaf-hash template slices bound into
 * `AmmPoolV2` so the pool derives `reserve_branch` and `lp_token` on chain from
 * `this.coin.token_id` with zero cyclic contract bindings and zero free call arguments.
 */
export function ammPoolTemplateBindings(
  lpTransferRules: string = UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
): AmmPoolTemplateBindings {
  const reserve = extractSingleTokenIdLeafSlices('std/defi/amm-reserve', {
    authority_token: PLACEHOLDER_TOKEN_ID,
  });
  const lp = extractSingleTokenIdLeafSlices('std/defi/amm-lp-token', {
    authority_token: PLACEHOLDER_TOKEN_ID,
    transfer_rules: lpTransferRules,
  });
  return {
    reserve_hash_prefix: reserve.hashPrefix,
    reserve_suffix: reserve.suffix,
    lp_hash_prefix: lp.hashPrefix,
    lp_suffix: lp.suffix,
  };
}
