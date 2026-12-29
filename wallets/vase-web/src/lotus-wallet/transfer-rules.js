// Universal canonical root of StandardTransferRules (edition 2026.2, optimizer v1)
// and PadmaSwap Profile A HolderWallet<owner: PublicKey> spend template helpers.
// Lives in a plain JS module so both Vite-bundled TypeScript (`wallet.ts`, `network.ts`)
// and Node-loaded modules (`contract-call.js`) share one source of truth.
export const UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT =
  '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32';

/**
 * The transfer rules of one token, read from this wallet's own unspent coins of it.
 *
 * Anybody can send the wallet a coin with branches `[stranger, wallet]`: with value 0 for any token,
 * with a real value for a token without rules. Outputs built with that branch would need the
 * stranger's signature. So a coin with value 0 says nothing, and a root other than the standard rules
 * counts only when every coin with a value carries it: real rules are on all coins of their token.
 * When coins with and without the standard rules are mixed, the largest decides, because a payment
 * spends it first.
 */
export function transferRulesOfTokenCoins(coins) {
  const held = coins
    .filter((coin) => coin.value > 0n)
    .sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
  const rules = held[0]?.transferRulesRoot;
  if (held.every((coin) => coin.transferRulesRoot === rules)) return rules;
  return held.find(
    ({ transferRulesRoot: r }) => !r || r === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  )?.transferRulesRoot;
}

/**
 * Exact byte reduction of a `HolderWallet<owner>` witness vs a type-1 keyhash witness:
 * - Script: 35B (`PUSH32(owner) CHECKSIGVERIFY OP_1`) vs 37B (`DUP BLAKE3 PUSH32(kh) EQUALVERIFY CHECKSIG`) = -2B
 * - Args: `[sig(64B)]` vs `[sig(64B), pubkey(32B)]` = -33B (`1B push len + 32B pubkey`)
 * Total: 35 bytes smaller per `holder-wallet` input.
 */
export const HOLDER_WALLET_WITNESS_DELTA_BYTES = 35;

/**
 * 35-byte program of `HolderWallet<owner: PublicKey>`:
 * `0x20 <32-byte x-only BIP-340 pubkey> 0xbc (CHECKSIGVERIFY) 0x4e (OP_1)`.
 */
export function lotusHolderWalletProgram(xOnlyPublicKey) {
  if (!(xOnlyPublicKey instanceof Uint8Array) || xOnlyPublicKey.length !== 32) {
    throw new RangeError('x-only public key must be 32 bytes');
  }
  const script = new Uint8Array(35);
  script[0] = 0x20;
  script.set(xOnlyPublicKey, 1);
  script[33] = 0xbc;
  script[34] = 0x4e;
  return script;
}

/**
 * Single-signature `LotusSignatureTemplate` for `HolderWallet<owner: PublicKey>`
 * (`arguments(sig) => [sig]`).
 */
export function lotusHolderWalletTemplate(xOnlyPublicKey) {
  const key = Uint8Array.from(xOnlyPublicKey);
  const script = lotusHolderWalletProgram(key);
  return Object.freeze({
    script,
    publicKey: Uint8Array.from(key),
    arguments: (signature) => [Uint8Array.from(signature)],
  });
}
