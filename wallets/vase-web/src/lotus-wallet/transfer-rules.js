// Universal canonical root of StandardTransferRules (edition 2026.2, optimizer v1)
// and PadmaSwap Profile A HolderWallet<owner: PublicKey> spend template helpers.
// Lives in a plain JS module so both Vite-bundled TypeScript (`wallet.ts`, `network.ts`)
// and Node-loaded modules (`contract-call.js`) share one source of truth.
import { schnorr } from '@noble/curves/secp256k1';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { decodeLotusTransaction, lotusBranchLeaf, lotusBranchProofRoot } from '@givelotus/nakamoto/lotus';

export const UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT =
  '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32';

/**
 * Chooses which of this wallet's coins of one token pay `needed`, and the transfer rules that the
 * token outputs of the same transaction then carry.
 *
 * Anybody can send the wallet a coin with branches `[stranger, wallet]`: with value 0 for any token,
 * with a real value for a token without rules. Outputs built with that branch would need the
 * stranger's signature. So a coin with value 0 says nothing, and a root other than the standard rules
 * counts only when the wallet holds no coin without rules or under the standard rules: real rules are
 * on all coins of their token.
 *
 * Coins without rules and coins under the standard rules are both the user's to spend. One kind pays
 * when it can: first a kind that `fits` the call, of those the one that needs the fewest coins, then
 * the kind of the largest coin. (Every coin costs a fee and one of the 256 inputs, and anybody can send
 * the wallet hundreds of small ones.) Together they pay only under the standard rules, which every
 * output of the token must then carry. That comes before a kind that does not fit.
 *
 * @template {{ readonly value: bigint, readonly transferRulesRoot?: string }} Coin
 * @param {readonly Coin[]} coins unspent coins of one token
 * @param {bigint} [needed]
 * @param {(rules: string | undefined) => boolean} [fits] whether the outputs of the call can carry these rules
 * @returns {{ rules: string | undefined, coins: Coin[] }}
 */
export function chooseTokenCoins(coins, needed = 0n, fits = () => true) {
  const held = coins
    .filter((coin) => coin.value > 0n)
    .sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
  const under = (rules) => ({ rules, coins: held.filter((coin) => coin.transferRulesRoot === rules) });
  const coinsNeeded = (list) => {
    let total = 0n;
    const last = list.findIndex((coin) => (total += coin.value) >= needed);
    return last < 0 ? Infinity : last;
  };
  const kinds = [...new Set(held.map((coin) => coin.transferRulesRoot))];
  const plain = kinds.filter((rules) => !rules || rules === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
  if (plain.length === 0) {
    const own = kinds.length > 1 ? kinds.filter(fits) : kinds;
    return own.length === 1 ? under(own[0]) : { rules: undefined, coins: held };
  }
  const together = {
    rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    coins: held.filter((coin) => plain.includes(coin.transferRulesRoot)),
  };
  const fewestFirst = (kindsOfCoins) =>
    kindsOfCoins
      .map((rules) => ({ choice: under(rules), count: coinsNeeded(under(rules).coins) }))
      .sort((a, b) => (a.count === b.count ? 0 : a.count - b.count))
      .map(({ choice }) => choice);
  const choices = [
    ...fewestFirst(plain.filter((rules) => fits(rules))),
    ...(fits(together.rules) ? [together] : []),
    ...fewestFirst(plain.filter((rules) => !fits(rules))),
  ];
  return (
    choices.find((choice) => coinsNeeded(choice.coins) < Infinity) ??
    (plain.length === 1 ? under(plain[0]) : together)
  );
}

/**
 * The transfer rules that this transaction replaces with `rules` for the token, or undefined.
 *
 * A coin that leaves its old rules proves nothing: rules may let the coins go, and then the holder moves
 * them under any branch. Only a signature by a key that the old rules name does, over
 * `blake3(token_id || new_rules || num2bin(version, 8))`: the attestation of `UpgradableRules`
 * (`tools/lotus-compiler/std/tokens/upgradable-token-rules.lotus`).
 *
 * @param {import('@givelotus/nakamoto/lotus').LotusChainDescriptor} chain
 * @param {Uint8Array} rawTransaction
 * @param {string} tokenId
 * @param {string} rules
 * @returns {string | undefined}
 */
export function rulesReplacedBy(chain, rawTransaction, tokenId, rules) {
  const subject = hexToBytes(tokenId + rules);
  const signs = (signature, version, script) => {
    const message = blake3(concatBytes(subject, version.subarray(0, 8)));
    return script.some(
      (op, i) => op === 0x20 && i + 33 <= script.length && schnorr.verify(signature, message, script.subarray(i + 1, i + 33)),
    );
  };
  for (const input of decodeLotusTransaction(chain, rawTransaction).inputs) {
    for (const { script, siblings, arguments: args } of input.kind === 'spend' ? input.witnesses : []) {
      const signatures = args.filter((arg) => arg.length === 64);
      const versions = args.filter((arg) => arg.length === 16);
      if (signatures.some((signature) => versions.some((version) => signs(signature, version, script)))) {
        return bytesToHex(lotusBranchProofRoot(chain, lotusBranchLeaf(chain, script), siblings));
      }
    }
  }
  return undefined;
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
