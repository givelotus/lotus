/**
 * 95/5 Canonical Standard Contract Library for Lotus V2 (`@lotus/v2-payment-compiler/std`).
 *
 * Pre-distributed, pragma-pinned standard templates with deterministic MAST BranchRoots
 * and human-readable wallet/exchange intent metadata.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
};

/** Universal BranchRoot of StandardTransferRules (zero-parameter, zero-freeze, zero-tax). */
export const UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT =
  '985e7562c70c1577cd7acdd208c0dfa36683860e0ed1931ed77574866389dbdc';

export const STANDARD_CONTRACTS: readonly StandardContractSpec[] = Object.freeze<StandardContractSpec[]>([
  // Fungible Tokens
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
    summary: 'HAS_STATE capped-supply mint controller with irreversible lock_mint.',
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
    summary: 'Capped-supply fungible token gated by a SupplyController authority coin.',
    walletBadge: 'Capped Supply Token',
    actions: { issue: 'Mint new tokens authorized by the SupplyController' },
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
    summary: 'HAS_STATE bounded NFT collection authority tracking minted item count.',
    walletBadge: 'NFT Collection Authority',
    actions: { mint_next: 'Authorize minting the next NFT in the collection' },
  },
  {
    id: 'std/nft/collection-mint',
    contract: 'NFTCollectionMint',
    kind: 'token',
    category: 'nft',
    file: 'nft/nft-collection.lotus',
    summary: 'NFT collection token mint enforcing value == 1 per item.',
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
    summary: '2-of-3 threshold Schnorr multisig with BIP-340 abstain support.',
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
      claim: 'Claim HTLC coins by revealing SHA-256 preimage with recipient signature',
      refund: 'Refund HTLC coins after timeout height with refund signature',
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
    summary: '0x-style partial-fill limit order with indexed injective payouts.',
    walletBadge: 'Partial-Fill Limit Order',
    actions: {
      fill: 'Fill limit order (full or partial) paying maker at output 2*i',
      cancel: 'Cancel open limit order and reclaim remaining funds',
    },
  },
  {
    id: 'std/defi/amm-pool-v2',
    contract: 'AmmPoolV2',
    kind: 'contract',
    category: 'defi',
    file: 'defi/amm-pool-v2.lotus',
    summary: 'Profile B constant-product AMM using HAS_STATE, MUL128_WIDE, and SQRT.',
    walletBadge: 'Constant-Product AMM (Zero Admin Keys)',
    actions: {
      first_deposit: 'Initialize AMM pool reserves and mint initial LP shares',
      swap_0_for_1: 'Swap asset 0 for asset 1 preserving 256-bit constant-product invariant',
    },
  },
]);

export function getStandardContract(id: string): StandardContractSpec | undefined {
  return STANDARD_CONTRACTS.find(spec => spec.id === id);
}

export function readStandardContractSource(id: string): string {
  const spec = getStandardContract(id);
  if (!spec) throw new Error(`unknown standard contract ${id}`);
  return readFileSync(join(STD_ROOT, spec.file), 'utf8');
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
