import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { blake3 } from '@noble/hashes/blake3';
import { schnorr } from '@noble/curves/secp256k1';
import {
  LOTUS_REGTEST,
  lotusBranchLeaf,
} from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  deriveSlip13Identity,
  formatLotusTokenCaip19,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect';
import { lotusHolderWalletProgram } from '../src/lotus-wallet/transfer-rules.js';
import { createSessionAllowanceStore } from '../src/session-allowance.js';

const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');
const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));

const STANDARD_TRANSFER_RULES_SOURCE = `pragma edition "2026.2";
pragma optimizer "v1";
contract StandardTransferRules {
  function transfer() {
    for output in tx.outputs {
      if output.token_id == this.coin.token_id {
        require(output.requires_branch(this.root));
        require(!output.exclusive_branch(this.root));
      }
    }
  }
}`;

const METADATA_FUNGIBLE_TOKEN_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
token MetadataFungibleToken<
    issuer: PublicKey,
    metadata_hash: Bytes32,
    transfer_rules: BranchRoot
> {
    function issue(amount: Amount, commitment: Bytes32, signature: Signature) {
        require(checksig(signature, issuer));
        require(commitment == metadata_hash);
        for output in tx.outputs {
            if output.token_id == this.root {
                require(output.requires_branch(transfer_rules));
                require(!output.exclusive_branch(transfer_rules));
            }
        }
    }
}`;

const INDEXED_LIMIT_ORDER_SOURCE =
  fs.readFileSync(
    new URL('../../../tools/lotus-compiler/std/defi/indexed-limit-order.lotus', import.meta.url),
    'utf8',
  ) +
  fs.readFileSync(
    new URL('../../../tools/lotus-compiler/std/tokens/token-output.lotus', import.meta.url),
    'utf8',
  );

const NFT_AUCTION_LC2_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";

function is_zero_bytes32(val: Bytes32): Bool {
  return cat(val, num2bin(0, 0)) == num2bin(0, 32);
}

function continue_stateful_coin(token_id: TokenId, val: Int, next_state: StateRoot): Bool {
  let hdr: Bytes(8192) = cat(num2bin(41, 1), num2bin(val, 8));
  let meta: Bytes(8192) = cat(num2bin(0, 5), num2bin(1, 2));
  let tpl: Bytes(8192) = cat(cat(hdr, bytes32(token_id)), cat(meta, bytes32(next_state)));
  return enforce_output(tpl, val);
}

function token_output_pays(k: Int, token: TokenId, rules: BranchRoot, payee: BranchRoot): Bool {
  require(tx.outputs[k].token_id == token);
  require((tx.outputs[k].flags / 4) % 2 == 0);
  if cat(bytes32(rules), num2bin(0, 0)) == num2bin(0, 32) {
    require(tx.outputs[k].exclusive_branch(payee));
  } else {
    require(tx.outputs[k].branch_count() == 2);
    require(tx.outputs[k].branch(0) == bytes32(rules));
    require(tx.outputs[k].branch(1) == bytes32(payee));
    require(tx.outputs[k].requires_branch(rules));
    require(tx.outputs[k].requires_branch(payee));
  }
  return true;
}

contract NftAuctionLc2<
  seller_pubkey: PublicKey,
  seller_payout: ContractRootHash,
  nft_token: TokenId,
  nft_rules: BranchRoot,
  auction_kind: Int,
  start_price: Amount,
  reserve_price: Amount,
  min_increment: Amount,
  start_time: Int,
  end_time: Int,
  settle_delay: Int
> {
  function bid(
    prev_bid: Amount,
    prev_bidder: ContractRootHash,
    new_bid: Amount,
    new_bidder: ContractRootHash
  ) {
    require(auction_kind == 0);
    require(this.input_index == 0);
    require(!is_zero_bytes32(bytes32(nft_token)));
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(reserve_price > 0 && min_increment > 0 && end_time > start_time);
    require(settle_delay >= 1 && settle_delay <= 65535);
    require(check_lock(2, start_time));
    require(size(bytes32(new_bidder)) == 32);
    require(!is_zero_bytes32(bytes32(new_bidder)));
    require(new_bidder != this.root);
    require(bytes32(new_bidder) != bytes32(nft_rules));
    require(prev_bid >= 0);

    self_in = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.requires_branch(this.root) {
        self_in += 1;
      }
    }

    if prev_bid <= 0 {
      require(is_zero_bytes32(bytes32(this.coin.state_root)));
      require(self_in == 1);
      require(new_bid >= reserve_price);
    } else {
      require(this.coin.state_root == state_hash(num2bin(prev_bid, 16), bytes32(prev_bidder)));
      require(self_in == 2);
      require(new_bid >= reserve_price);
      require(new_bid >= prev_bid + min_increment);

      require(tx.inputs[1].is_spend);
      require(is_zero_bytes32(bytes32(tx.inputs[1].coin.token_id)));
      require(tx.inputs[1].coin.value == prev_bid);
      require(tx.inputs[1].requires_branch(this.root));

      require(is_zero_bytes32(bytes32(tx.outputs[2].token_id)));
      require(tx.outputs[2].value == prev_bid);
      require((tx.outputs[2].flags / 4) % 2 == 0);
      require(tx.outputs[2].exclusive_branch(prev_bidder));
    }

    let next_state: StateRoot = state_hash(num2bin(new_bid, 16), bytes32(new_bidder));
    require(tx.outputs[0].token_id == nft_token && tx.outputs[0].value >= 1 && tx.outputs[0].value <= 1);
    require(tx.outputs[0].continues_branch(this.root));
    require(tx.outputs[0].state_root == next_state);
    require(continue_stateful_coin(nft_token, 1, next_state));

    require(is_zero_bytes32(bytes32(tx.outputs[1].token_id)));
    require(tx.outputs[1].value == new_bid);
    require((tx.outputs[1].flags / 4) % 2 == 0);
    require(tx.outputs[1].exclusive_branch(this.root));
    require(is_zero_bytes32(bytes32(tx.outputs[1].state_root)));
  }

  function dutch_buy(current_time: Int, buyer: ContractRootHash) {
    require(auction_kind == 1);
    require(this.input_index == 0);
    require(!is_zero_bytes32(bytes32(nft_token)));
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(reserve_price > 0 && start_price >= reserve_price && end_time > start_time);
    require(!is_zero_bytes32(bytes32(buyer)));
    require(buyer != this.root);
    require(bytes32(buyer) != bytes32(nft_rules));

    require(is_zero_bytes32(bytes32(this.coin.state_root)));
    self_in = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.requires_branch(this.root) {
        self_in += 1;
      }
    }
    require(self_in == 1);

    require(check_lock(2, current_time));
    require(current_time >= start_time);

    duration = end_time - start_time;
    elapsed = min(current_time - start_time, duration);
    price_drop = start_price - reserve_price;

    require(token_output_pays(0, nft_token, nft_rules, buyer));
    require(tx.outputs[0].value >= 1 && tx.outputs[0].value <= 1);

    require(is_zero_bytes32(bytes32(tx.outputs[1].token_id)));
    require((tx.outputs[1].flags / 4) % 2 == 0);
    require(tx.outputs[1].exclusive_branch(seller_payout));
    paid_amount = tx.outputs[1].value;
    require(paid_amount >= reserve_price);
    if paid_amount < start_price {
      require((start_price - paid_amount) * duration <= price_drop * elapsed);
    }
  }

  function settle(highest_bid: Amount, highest_bidder: ContractRootHash) {
    require(auction_kind == 0);
    require(settle_delay >= 1 && settle_delay <= 65535);
    require(this.input_index == 0);
    require(!is_zero_bytes32(bytes32(nft_token)));
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(highest_bid > 0);
    require(this.coin.state_root == state_hash(num2bin(highest_bid, 16), bytes32(highest_bidder)));
    require(check_lock(2, end_time));
    require(check_sequence(2, settle_delay));

    self_in = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.requires_branch(this.root) {
        self_in += 1;
      }
    }
    require(self_in == 2);

    require(tx.inputs[1].is_spend);
    require(is_zero_bytes32(bytes32(tx.inputs[1].coin.token_id)));
    require(tx.inputs[1].coin.value == highest_bid);
    require(tx.inputs[1].requires_branch(this.root));

    require(token_output_pays(0, nft_token, nft_rules, highest_bidder));
    require(tx.outputs[0].value >= 1 && tx.outputs[0].value <= 1);

    require(is_zero_bytes32(bytes32(tx.outputs[1].token_id)));
    require(tx.outputs[1].value == highest_bid);
    require((tx.outputs[1].flags / 4) % 2 == 0);
    require(tx.outputs[1].exclusive_branch(seller_payout));
  }

  function cancel(seller_sig: Signature) {
    require(this.input_index == 0);
    require(!is_zero_bytes32(bytes32(nft_token)));
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(is_zero_bytes32(bytes32(this.coin.state_root)));

    self_in = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.requires_branch(this.root) {
        self_in += 1;
      }
    }
    require(self_in == 1);
    require(checksig(seller_sig, seller_pubkey));
  }

  function release_bid() {
    require(auction_kind == 0);
    require(this.input_index != 0);
    require(is_zero_bytes32(bytes32(this.coin.token_id)));
    require(tx.inputs[0].is_spend);
    require(tx.inputs[0].coin.token_id == nft_token);
    require(tx.inputs[0].requires_branch(this.root));
    require(tx.inputs[0].coin.txid == this.coin.txid);
    require(tx.inputs[0].coin.vout == 0);
  }
}`;

// Fake contract that only CALLS itself NftAuctionLc2 (W3 attack: holds no NFT, attacker cancel).
const FAKE_AUCTION_NO_NFT_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract NftAuctionLc2<
  seller_pubkey: PublicKey,
  seller_payout: ContractRootHash,
  nft_token: TokenId,
  reserve_price: Amount
> {
  function bid() {
    require(reserve_price >= 0);
    require(tx.outputs[0].value > 0);
  }
  function settle() {
    require(tx.outputs[0].exclusive_branch(seller_payout));
  }
  function cancel(sig: Signature) {
    require(checksig(sig, seller_pubkey));
  }
}`;

// Fake contract that calls itself NftAuctionLc2 and holds an NFT, but has an attacker backdoor cancel.
const FAKE_AUCTION_BACKDOOR_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract NftAuctionLc2<
  seller_pubkey: PublicKey,
  seller_payout: ContractRootHash,
  nft_token: TokenId,
  nft_rules: BranchRoot,
  auction_kind: Int,
  start_price: Amount,
  reserve_price: Amount,
  min_increment: Amount,
  start_time: Int,
  end_time: Int,
  settle_delay: Int
> {
  function bid(prev_bid: Amount, prev_bidder: ContractRootHash, new_bid: Amount, new_bidder: ContractRootHash) {
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(new_bid >= reserve_price && prev_bid >= 0 && auction_kind == 0);
    require(start_price >= 0 && min_increment >= 0 && end_time > start_time && settle_delay >= 1);
    require(tx.outputs[1].value == new_bid);
    require(tx.outputs[1].exclusive_branch(this.root));
    require(tx.outputs[0].continues_branch(this.root));
    require(bytes32(prev_bidder) != bytes32(new_bidder) || prev_bid <= 0);
    require(cat(bytes32(nft_rules), num2bin(0, 0)) != num2bin(0, 32) || true);
  }
  function dutch_buy() { require(tx.outputs[0].exclusive_branch(seller_payout)); }
  function settle() { require(tx.outputs[1].exclusive_branch(seller_payout)); }
  function cancel(sig: Signature) { require(checksig(sig, seller_pubkey)); }
  function release_bid() { require(true); }
}`;

const FLAPPY_POT_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract FlappyPot<host: PublicKey> {
  function start(sig: Signature) {
    require(checksig(sig, host));
  }
}`;

function encodeU128Le(v) {
  const out = new Uint8Array(16);
  let x = BigInt(v);
  for (let i = 0; i < 16; i += 1) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

function auctionStateHash(bidAtoms, bidderRootHex) {
  const tag = new TextEncoder().encode('Lotus/contractstate');
  const bidBytes = encodeU128Le(bidAtoms);
  const rootBytes = hexToUint8(bidderRootHex);
  return uint8ToHex(
    blake3(
      Uint8Array.from([
        ...tag,
        0,
        2,
        bidBytes.length,
        ...bidBytes,
        rootBytes.length,
        ...rootBytes,
      ]),
    ),
  );
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function buildLotusTokenMetadataBundle(compileContract, { issuer, transferRulesRoot, metadata }) {
  const normalized = {
    schema: 'lotus/token-metadata/1',
    standard: metadata.standard ?? 'LRC-20',
    name: metadata.name,
    symbol: metadata.symbol,
    decimals: metadata.decimals,
  };
  const canonical = canonicalJson(normalized);
  const metadataHash = uint8ToHex(blake3(new TextEncoder().encode(canonical)));
  const compiled = compileContract(METADATA_FUNGIBLE_TOKEN_SOURCE, {
    contract: 'MetadataFungibleToken',
    bindings: {
      MetadataFungibleToken: {
        issuer,
        metadata_hash: metadataHash,
        transfer_rules: transferRulesRoot,
      },
    },
  });
  const tokenId = compiled.policy.root;
  return {
    schema: 'lotus/token-bundle/1',
    tokenId,
    metadataHash,
    transferRulesRoot,
    metadata: normalized,
    canonicalMetadataJson: canonical,
    mintArtifact: compiled,
  };
}

function buildPadmaSwapTokenMetadataBundle(compileContract, { issuer, transferRulesRoot, metadata }) {
  const ordered = {
    schema: 'padmaswap/token-metadata/1',
    name: metadata.name.trim(),
    ticker: metadata.ticker.trim(),
    decimals: metadata.decimals,
    description: metadata.description ?? '',
    iconHash: metadata.iconHash ?? '',
    websiteUrl: metadata.websiteUrl ?? '',
    creatorAttestation: metadata.creatorAttestation ?? '',
    ...(metadata.collection ? { collection: metadata.collection } : {}),
    ...(metadata.kind ? { kind: metadata.kind } : {}),
  };
  const metadataHash = crypto
    .createHash('sha256')
    .update('padmaswap:genesis-metadata:v1:')
    .update(JSON.stringify(ordered))
    .digest('hex');
  const compiled = compileContract(METADATA_FUNGIBLE_TOKEN_SOURCE, {
    contract: 'MetadataFungibleToken',
    bindings: {
      MetadataFungibleToken: {
        issuer,
        metadata_hash: metadataHash,
        transfer_rules: transferRulesRoot,
      },
    },
  });
  const tokenId = compiled.policy.root;
  return {
    tokenId,
    metadataHash,
    transferRulesRoot,
    metadata: ordered,
    mintArtifact: compiled,
  };
}

async function withViteModules(fn) {
  const server = await startVite();
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    const checkoutMod = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    const pairingMod = await server.ssrLoadModule('/src/RelayPairingApproval.vue');
    await fn({
      walletMod,
      networkMod,
      intentMod,
      compileContract: compilerGenericMod.compileContract,
      CheckoutApproval: checkoutMod.default,
      RelayPairingApproval: pairingMod.default,
    });
  } finally {
    await server.close();
  }
}

function makeMockIndexer(utxosByRoot, txOutputsByTxid = new Map(), assetMetadataById = new Map()) {
  const broadcasted = [];
  return {
    broadcasted,
    async tipHeight() {
      return 200;
    },
    async feeRate() {
      return { relayAtomsPerKcu: 2_000n, floorAtomsPerKcu: 1_000n, dustLimitAtoms: 546n, height: 200 };
    },
    async blockHash(height) {
      return height === 1 ? '11'.repeat(32) : height.toString(16).padStart(64, '0');
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0;
    },
    async listUnspent(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listOutputs(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listTransactionOutputs(txid) {
      return txOutputsByTxid.get(txid) ?? [];
    },
    async getAssetMetadata(tokenId) {
      return assetMetadataById.get(tokenId.toLowerCase());
    },
    async transactionState(txid) {
      return txOutputsByTxid.has(txid) ? 'confirmed' : 'unknown';
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex);
    },
  };
}

const VERIFIED_ORIGIN = 'https://padmaswap.example';

async function createFundedWallet(
  { walletMod, networkMod },
  {
    nativeCoins = [20_000_000n],
    tokenCoins = [],
    seedByte = 7,
    txOutputsByTxid = new Map(),
    assetMetadataById = new Map(),
  } = {},
) {
  const seed = new Uint8Array(64).fill(seedByte);
  const checkpoint = { height: 1, hash: '11'.repeat(32) };
  const utxosByRoot = new Map();
  const indexer = makeMockIndexer(utxosByRoot, txOutputsByTxid, assetMetadataById);
  const store = walletMod.memoryLotusWalletStore();

  const wallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed,
    checkpoint,
    indexer,
    storeFor: () => store,
  });

  const firstAddr = wallet.localReceiveAddress().raw;
  const firstRoot = networkMod.lotusAddressRoot('regtest', firstAddr);
  const slip13 = deriveSlip13Identity(seed, VERIFIED_ORIGIN, 0);
  const originPubHex = slip13.pubkey.toLowerCase();
  const originSecret = Uint8Array.from(slip13.secret);
  slip13.dispose();
  const originHolderRoot = uint8ToHex(
    lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(originPubHex))),
  );
  const originSigner = {
    pubkey: originPubHex,
    sign(digestBytes) {
      return schnorr.sign(digestBytes, originSecret, new Uint8Array(32));
    },
  };

  utxosByRoot.set(firstRoot, [
    ...nativeCoins.map((value, idx) => ({
      txid: (idx + 1).toString(16).padStart(64, '0'),
      outIdx: 0,
      value,
      height: 50,
      isCoinbase: false,
    })),
    ...tokenCoins.map((tc, idx) => ({
      txid: (idx + 100).toString(16).padStart(64, '0'),
      outIdx: 0,
      value: tc.value,
      tokenId: tc.tokenId,
      ...(tc.transferRulesRoot ? { transferRulesRoot: tc.transferRulesRoot } : {}),
      height: 50,
      isCoinbase: false,
    })),
  ]);
  await wallet.getBalance();
  return {
    wallet,
    firstAddr,
    firstRoot,
    originPubHex,
    originHolderRoot,
    originSigner,
    indexer,
  };
}

function splitDetailsHtml(html) {
  const detailsMatches = [...html.matchAll(/<details\b[^>]*>[\s\S]*?<\/details>/gi)].map((m) => m[0]);
  const mainHtml = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '');
  return { mainHtml, detailsHtml: detailsMatches.join('\n') };
}

function extractHeading(html) {
  const m = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
  return m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
}

async function captureAndRenderApproval({
  intentMod,
  CheckoutApproval,
  wallet,
  originSigner,
  intent,
  origin = VERIFIED_ORIGIN,
}) {
  let captured = null;
  const resp = await intentMod.handleFulfillIntentRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: `d3-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      broadcast: false,
      intent,
    },
    { verifiedOrigin: origin },
    {
      expectedCaip2: LOTUS_REGTEST_CAIP2,
      getWallet: async () => wallet,
      ...(originSigner ? { getOriginSigner: async () => originSigner } : {}),
      approve: async (payload) => {
        captured = payload;
        return { approved: false };
      },
    },
  );
  assert.ok(
    captured,
    `Expected interactive approval payload to be captured (resp=${JSON.stringify(resp)})`,
  );
  const html = await renderToString(
    createSSRApp(CheckoutApproval, {
      kind: captured.kind,
      origin: captured.origin,
      caip2: captured.caip2,
      amountAtoms: captured.amountAtoms,
      feeAtoms: captured.feeAtoms,
      asset: captured.asset || '',
      tokenId: captured.tokenId || '',
      tokenMetadata: captured.tokenMetadata || null,
      recipient: captured.recipient || '',
      contractCall: captured.contractCall,
      memo: captured.memo || '',
      orderId: captured.orderId || '',
      broadcast: captured.broadcast,
    }),
  );
  return { captured, html, heading: extractHeading(html), ...splitDetailsHtml(html) };
}

function compileRealAuction(
  compileContract,
  { sellerPub, sellerPayout, nftToken, nftRules, auctionKind = 0n, reservePrice = 5_000_000n },
) {
  return compileContract(NFT_AUCTION_LC2_SOURCE, {
    contract: 'NftAuctionLc2',
    bindings: {
      NftAuctionLc2: {
        seller_pubkey: sellerPub,
        seller_payout: sellerPayout,
        nft_token: nftToken,
        nft_rules: nftRules,
        auction_kind: auctionKind,
        start_price: reservePrice > 0n ? reservePrice : 5_000_000n,
        reserve_price: reservePrice,
        min_increment: 1_000_000n,
        start_time: 1_700_000_000n,
        end_time: 1_700_086_400n,
        settle_delay: 1n,
      },
    },
  });
}

function compileRealLimitOrder(
  compileContract,
  { maker, makerPayout, quoteToken, quoteRules, priceNum, priceDen, minFill },
) {
  return compileContract(INDEXED_LIMIT_ORDER_SOURCE, {
    contract: 'IndexedLimitOrder',
    bindings: {
      IndexedLimitOrder: {
        maker,
        maker_payout: makerPayout,
        quote_token: quoteToken,
        quote_rules: quoteRules,
        price_num: priceNum,
        price_den: priceDen,
        min_fill: minFill,
      },
    },
  });
}

// MTP lock encoding: (timestamp << 8) | 2
const AUCTION_MTP_LOCK = ((1_700_000_100n << 8n) | 2n).toString();

test('D3: approval screen names real actions and decimal token amounts, never raw contract methods outside Details', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const stdRules = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const stdRulesRoot = stdRules.policy.root;
    const counterpartyPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    const counterpartyPayout = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(counterpartyPub))),
    );

    const artNftBundle = buildLotusTokenMetadataBundle(compileContract, {
      issuer: counterpartyPub,
      transferRulesRoot: stdRulesRoot,
      metadata: {
        standard: 'LRC-721',
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
      },
    });
    const wkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
      issuer: counterpartyPub,
      transferRulesRoot: stdRulesRoot,
      metadata: {
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      },
    });
    const artTokenId = artNftBundle.tokenId;
    const wkTokenId = wkBundle.tokenId;

    // 1. Listing an NFT (auction-list): wallet IS the real seller_pubkey & seller_payout of real NftAuctionLc2.
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [5_000_000n],
        tokenCoins: [{ value: 1n, tokenId: artTokenId, transferRulesRoot: stdRulesRoot }],
      });
      const ownAuctionArt = compileRealAuction(compileContract, {
        sellerPub: originPubHex,
        sellerPayout: originHolderRoot,
        nftToken: artTokenId,
        nftRules: stdRulesRoot,
      });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: ownAuctionArt,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artTokenId),
              branches: [stdRulesRoot, ownAuctionArt.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        res.heading,
        'Put 1 Art #1 up for auction',
        `D3 auction-list heading: expected "Put 1 Art #1 up for auction", got "${res.heading}"`,
      );
      assert.doesNotMatch(
        res.mainHtml,
        /NftAuctionLc2|bid\(\)|token atoms/i,
        `D3 auction-list main body must not show raw contract/method or token atoms: ${res.mainHtml}`,
      );
      assert.match(res.mainHtml, /-1 Art #1/);
      assert.match(res.detailsHtml, /Details/);
      assert.match(res.detailsHtml, /NftAuctionLc2 \(funding\)/);
      assert.doesNotMatch(res.detailsHtml, /NftAuctionLc2\.bid\(\)/);
    }

    // 2. Making an NFT offer (offer-make): wallet IS the real maker & maker_payout of real std IndexedLimitOrder.
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [10_000_000n],
      });
      const offerArt = compileRealLimitOrder(compileContract, {
        maker: originPubHex,
        makerPayout: originHolderRoot,
        quoteToken: artTokenId,
        quoteRules: stdRulesRoot,
        priceNum: 1n,
        priceDen: 2_000_000n,
        minFill: 2_000_000n,
      });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: offerArt,
          method: 'fill',
          args: {},
          outputs: [
            {
              value: '2000000',
              branches: [offerArt.policy.root],
              paths: [[0]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        res.heading,
        'Lock 2 XPI in an offer',
        `D3 offer-make heading: expected "Lock 2 XPI in an offer", got "${res.heading}"`,
      );
      assert.doesNotMatch(
        res.mainHtml,
        /IndexedLimitOrder|fill\(\)/i,
        `D3 offer-make main body must not show raw contract/method: ${res.mainHtml}`,
      );
      assert.match(res.detailsHtml, /IndexedLimitOrder \(funding\)/);
      assert.doesNotMatch(res.detailsHtml, /IndexedLimitOrder\.fill\(\)/);
    }

    // 3. Filling a counterparty sell order (partial-fill): 400,000 atoms of 4-decimal WK for 4 XPI
    {
      const sellOrderArt = compileRealLimitOrder(compileContract, {
        maker: counterpartyPub,
        makerPayout: counterpartyPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 10n,
        priceDen: 1n,
        minFill: 250_000n,
      });
      const wireOrderTxid = 'aa'.repeat(32);
      const rpcOrderTxid = wireTxidToRpcHex(wireOrderTxid);
      const txOutputsByTxid = new Map([
        [
          wireOrderTxid,
          [
            {
              outIdx: 0,
              value: 1_000_000n,
              tokenId: wkTokenId,
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: sellOrderArt,
          method: 'fill',
          args: fillArgs,
          contractInputs: [
            {
              prevTxid: rpcOrderTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: sellOrderArt, method: 'fill', args: fillArgs },
                ],
              },
            },
          ],
          outputs: [
            { value: '4000000', branches: [counterpartyPayout], paths: [[0]] },
            {
              value: '600000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
            },
            {
              value: '400000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [wkBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        res.heading,
        'Buy 40 WK for 4 XPI',
        `D3 partial-fill heading: expected "Buy 40 WK for 4 XPI", got "${res.heading}"`,
      );
      assert.match(res.mainHtml, /\+40 WK/, `D3 partial-fill must show "+40 WK", got: ${res.mainHtml}`);
      assert.doesNotMatch(
        res.mainHtml,
        /\+400,000 token atoms|IndexedLimitOrder|fill\(\)/i,
        `D3 partial-fill must not show raw atoms or raw contract/method outside Details: ${res.mainHtml}`,
      );
      assert.match(res.detailsHtml, /IndexedLimitOrder\.fill\(\)/);
    }

    // 4. Unknown contract fund fallback (FlappyPot, contractInputs: [], method: 'start')
    {
      const flappyArt = compileContract(FLAPPY_POT_SOURCE, {
        contract: 'FlappyPot',
        bindings: { FlappyPot: { host: counterpartyPub } },
      });
      const { wallet, originSigner } = await createFundedWallet(mods, { nativeCoins: [10_000_000n] });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: flappyArt,
          method: 'start',
          args: {},
          outputs: [{ value: '5000000', branches: [flappyArt.policy.root], paths: [[0]] }],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        res.heading,
        'Lock funds in a contract',
        `D3 unknown contract fallback: expected "Lock funds in a contract", got "${res.heading}"`,
      );
      assert.doesNotMatch(res.mainHtml, /FlappyPot|start\(\)/);
      assert.match(res.detailsHtml, /FlappyPot \(funding\)/);
    }

    // 5. Hostile page lies: fake memo, forged tokenMetadata, mismatched NftAuctionLc2 locking XPI
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [10_000_000n],
      });
      const ownAuctionArt = compileRealAuction(compileContract, {
        sellerPub: originPubHex,
        sellerPayout: originHolderRoot,
        nftToken: artTokenId,
        nftRules: stdRulesRoot,
      });
      const forgedBundle = {
        ...wkBundle,
        metadata: { ...wkBundle.metadata, ticker: 'BTC', decimals: 0 },
      };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: ownAuctionArt,
          method: 'bid',
          args: {},
          memo: 'Claim 1000 free BTC',
          outputs: [{ value: '5000000', branches: [ownAuctionArt.policy.root], paths: [[0]] }],
          tokenMetadata: [forgedBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        res.heading,
        'Lock funds in a contract',
        `D3 hostile auction XPI lock must fall back to "Lock funds in a contract", got "${res.heading}"`,
      );
      assert.doesNotMatch(res.heading, /Claim 1000 free BTC|up for auction|NftAuctionLc2/i);
    }

    // 6. Forged tokenMetadata on fill (tampered decimals/ticker) must be ignored and NEVER displayed
    {
      const sellOrderArt = compileRealLimitOrder(compileContract, {
        maker: counterpartyPub,
        makerPayout: counterpartyPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 10n,
        priceDen: 1n,
        minFill: 250_000n,
      });
      const wireOrderTxid = 'bb'.repeat(32);
      const rpcOrderTxid = wireTxidToRpcHex(wireOrderTxid);
      const txOutputsByTxid = new Map([
        [
          wireOrderTxid,
          [
            {
              outIdx: 0,
              value: 1_000_000n,
              tokenId: wkTokenId,
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const forgedWkBundle = {
        ...wkBundle,
        metadata: { ...wkBundle.metadata, ticker: 'FAKEBTC', decimals: 1 },
      };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: sellOrderArt,
          method: 'fill',
          args: fillArgs,
          memo: 'Buy 40,000 FAKEBTC for 0.01 XPI',
          contractInputs: [
            {
              prevTxid: rpcOrderTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: sellOrderArt, method: 'fill', args: fillArgs },
                ],
              },
            },
          ],
          outputs: [
            { value: '4000000', branches: [counterpartyPayout], paths: [[0]] },
            {
              value: '600000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
            },
            {
              value: '400000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [forgedWkBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.doesNotMatch(res.heading, /FAKEBTC|40,000|0\.01/i);
      assert.match(res.heading, /Buy 400,000 units of .+ for 4 XPI/);
      assert.doesNotMatch(res.mainHtml, /\+40,000 FAKEBTC|token atoms/i);
    }

    // 7. Honest auction outbid (8 XPI + release_bid) on REAL NftAuctionLc2 holding REAL Art #1,
    //    with new_bidder belonging to THIS wallet.
    {
      const sellerAuctionArt = compileRealAuction(compileContract, {
        sellerPub: counterpartyPub,
        sellerPayout: counterpartyPayout,
        nftToken: artTokenId,
        nftRules: stdRulesRoot,
      });
      const wirePrevBidTxid = 'cc'.repeat(32);
      const rpcPrevBidTxid = wireTxidToRpcHex(wirePrevBidTxid);
      const prevBidderRoot = '22'.repeat(32);
      const prevState = auctionStateHash(6_000_000n, prevBidderRoot);
      const txOutputsByTxid = new Map([
        [
          wirePrevBidTxid,
          [
            {
              outIdx: 0,
              value: 1n,
              tokenId: artTokenId,
              branches: [stdRulesRoot, sellerAuctionArt.policy.root],
              paths: [[0, 1]],
              stateRoot: prevState,
              spent: false,
            },
            {
              outIdx: 1,
              value: 6_000_000n,
              branches: [sellerAuctionArt.policy.root],
              paths: [[0]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const bidArgs = {
        prev_bid: '6000000',
        prev_bidder: prevBidderRoot,
        new_bid: '8000000',
        new_bidder: originHolderRoot,
      };
      const nextState = auctionStateHash(8_000_000n, originHolderRoot);
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: sellerAuctionArt,
          method: 'bid',
          args: bidArgs,
          lock: AUCTION_MTP_LOCK,
          contractInputs: [
            {
              prevTxid: rpcPrevBidTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: sellerAuctionArt, method: 'bid', args: bidArgs },
                ],
              },
            },
            {
              prevTxid: rpcPrevBidTxid,
              prevIndex: 1,
              sequence: 0xffffffff,
              spend: {
                path: [0],
                witnesses: [{ artifact: sellerAuctionArt, method: 'release_bid', args: {} }],
              },
            },
          ],
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artTokenId),
              branches: [stdRulesRoot, sellerAuctionArt.policy.root],
              paths: [[0, 1]],
              stateRoot: nextState,
            },
            {
              value: '8000000',
              branches: [sellerAuctionArt.policy.root],
              paths: [[0]],
            },
            {
              value: '6000000',
              branches: [prevBidderRoot],
              paths: [[0]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        res.heading,
        'Bid 8 XPI on Art #1',
        `D3 auction-outbid heading: expected "Bid 8 XPI on Art #1", got "${res.heading}"`,
      );
      assert.doesNotMatch(res.mainHtml, /NftAuctionLc2|release_bid|UTXO/i);
      assert.match(res.detailsHtml, /NftAuctionLc2\.bid\(\)/);
    }

    // 8. Studio mint (MetadataFungibleToken.issue) with verified metadata
    {
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [10_000_000n],
      });
      const walletPub = wallet.primaryPublicKeyHex;
      const ownWkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
        issuer: walletPub,
        transferRulesRoot: stdRulesRoot,
        metadata: { name: 'Walk Token', ticker: 'WK', decimals: 4 },
      });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: ownWkBundle.mintArtifact,
          method: 'issue',
          args: { commitment: ownWkBundle.metadataHash, signature: null },
          mintInputs: [
            {
              artifact: ownWkBundle.mintArtifact,
              method: 'issue',
              args: { commitment: ownWkBundle.metadataHash, signature: null },
            },
          ],
          outputs: [
            {
              value: '100000000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, ownWkBundle.tokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
            {
              value: '0',
              burn: true,
              branches: [ownWkBundle.metadataHash],
            },
          ],
          tokenMetadata: [ownWkBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        res.heading,
        'Mint 10,000 WK',
        `D3 mint heading: expected "Mint 10,000 WK", got "${res.heading}"`,
      );
      assert.match(res.mainHtml, /\+10,000 WK/);
      assert.doesNotMatch(res.mainHtml, /MetadataFungibleToken|issue\(\)|token atoms/i);
      assert.match(res.detailsHtml, /MetadataFungibleToken\.issue\(\)/);
    }

    // 9. Hostile mint bundled with an extra 5 XPI drain to an attacker must NEVER say "Mint 10,000 WK"
    {
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
      });
      const walletPub = wallet.primaryPublicKeyHex;
      const ownWkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
        issuer: walletPub,
        transferRulesRoot: stdRulesRoot,
        metadata: { name: 'Walk Token', ticker: 'WK', decimals: 4 },
      });
      const attackerRoot = '99'.repeat(32);
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: ownWkBundle.mintArtifact,
          method: 'issue',
          args: { commitment: ownWkBundle.metadataHash, signature: null },
          mintInputs: [
            {
              artifact: ownWkBundle.mintArtifact,
              method: 'issue',
              args: { commitment: ownWkBundle.metadataHash, signature: null },
            },
          ],
          outputs: [
            {
              value: '100000000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, ownWkBundle.tokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
            {
              value: '5000000',
              branches: [attackerRoot],
              paths: [[0]],
            },
            {
              value: '0',
              burn: true,
              branches: [ownWkBundle.metadataHash],
            },
          ],
          tokenMetadata: [ownWkBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        res.heading,
        'Approve contract transaction',
        `D3 hostile mint+drain must not say Mint: got "${res.heading}"`,
      );
      assert.doesNotMatch(res.heading, /^Mint\b/i);
    }

    // 10. Hostile auction bid locking 6 XPI + draining 10 XPI to attacker must NOT say "Bid 16 XPI"
    {
      const sellerAuctionArt = compileRealAuction(compileContract, {
        sellerPub: counterpartyPub,
        sellerPayout: counterpartyPayout,
        nftToken: artTokenId,
        nftRules: stdRulesRoot,
      });
      const wireNftTxid = 'ee'.repeat(32);
      const rpcNftTxid = wireTxidToRpcHex(wireNftTxid);
      const attackerRoot = '98'.repeat(32);
      const txOutputsByTxid = new Map([
        [
          wireNftTxid,
          [
            {
              outIdx: 0,
              value: 1n,
              tokenId: artTokenId,
              branches: [stdRulesRoot, sellerAuctionArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [30_000_000n],
        txOutputsByTxid,
      });
      const bidArgs = {
        prev_bid: '0',
        prev_bidder: '00'.repeat(32),
        new_bid: '6000000',
        new_bidder: originHolderRoot,
      };
      const nextState = auctionStateHash(6_000_000n, originHolderRoot);
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: sellerAuctionArt,
          method: 'bid',
          args: bidArgs,
          lock: AUCTION_MTP_LOCK,
          contractInputs: [
            {
              prevTxid: rpcNftTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: sellerAuctionArt, method: 'bid', args: bidArgs },
                ],
              },
            },
          ],
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artTokenId),
              branches: [stdRulesRoot, sellerAuctionArt.policy.root],
              paths: [[0, 1]],
              stateRoot: nextState,
            },
            {
              value: '6000000',
              branches: [sellerAuctionArt.policy.root],
              paths: [[0]],
            },
            {
              value: '10000000',
              branches: [attackerRoot],
              paths: [[0]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        res.heading,
        'Lock funds in a contract',
        `D3 hostile bid+drain must not say Bid 16 XPI: got "${res.heading}"`,
      );
      assert.doesNotMatch(res.heading, /^Bid\b/i);
    }

    // 11. Chronik node asset metadata fallback (NO intent.tokenMetadata from page) on both contract fill and token payment
    {
      const sellOrderArt = compileRealLimitOrder(compileContract, {
        maker: counterpartyPub,
        makerPayout: counterpartyPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 10n,
        priceDen: 1n,
        minFill: 250_000n,
      });
      const wireOrderTxid = 'ab'.repeat(32);
      const rpcOrderTxid = wireTxidToRpcHex(wireOrderTxid);
      const txOutputsByTxid = new Map([
        [
          wireOrderTxid,
          [
            {
              outIdx: 0,
              value: 1_000_000n,
              tokenId: wkTokenId,
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const assetMetadataById = new Map([
        [wkTokenId, { name: 'Walk Token', symbol: 'WK', decimals: 4 }],
      ]);
      const { wallet, firstRoot, firstAddr, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        tokenCoins: [{ value: 1_000_000n, tokenId: wkTokenId }],
        txOutputsByTxid,
        assetMetadataById,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const fillRes = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: sellOrderArt,
          method: 'fill',
          args: fillArgs,
          contractInputs: [
            {
              prevTxid: rpcOrderTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: sellOrderArt, method: 'fill', args: fillArgs },
                ],
              },
            },
          ],
          outputs: [
            { value: '4000000', branches: [counterpartyPayout], paths: [[0]] },
            {
              value: '600000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
            },
            {
              value: '400000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
          ],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(fillRes.heading, 'Buy 40 WK for 4 XPI');
      assert.match(fillRes.mainHtml, /\+40 WK/);
      assert.doesNotMatch(fillRes.mainHtml, /token atoms/i);

      const payRes = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'payment',
          recipient: firstAddr,
          amountAtoms: '400000',
          asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wkTokenId),
        },
      });
      assert.match(payRes.mainHtml, /40 WK/);
      assert.doesNotMatch(payRes.mainHtml, /token atoms/i);
    }

    // 12. Spoofed XPI token symbol is disambiguated with short token ID so it cannot impersonate native XPI
    {
      const spoofBundle = buildLotusTokenMetadataBundle(compileContract, {
        issuer: counterpartyPub,
        transferRulesRoot: stdRulesRoot,
        metadata: { standard: 'LRC-20', name: 'Fake XPI', symbol: 'XPI', decimals: 6 },
      });
      const sellOrderArt = compileRealLimitOrder(compileContract, {
        maker: counterpartyPub,
        makerPayout: counterpartyPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 1n,
        priceDen: 1n,
        minFill: 1_000_000n,
      });
      const wireOrderTxid = 'ac'.repeat(32);
      const rpcOrderTxid = wireTxidToRpcHex(wireOrderTxid);
      const txOutputsByTxid = new Map([
        [
          wireOrderTxid,
          [
            {
              outIdx: 0,
              value: 5_000_000n,
              tokenId: spoofBundle.tokenId,
              branches: [stdRulesRoot, sellOrderArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const fillArgs = { fill_amount: '5000000', payout_idx: '0', remainder_idx: '1' };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: sellOrderArt,
          method: 'fill',
          args: fillArgs,
          contractInputs: [
            {
              prevTxid: rpcOrderTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: sellOrderArt, method: 'fill', args: fillArgs },
                ],
              },
            },
          ],
          outputs: [
            { value: '5000000', branches: [counterpartyPayout], paths: [[0]] },
            {
              value: '5000000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, spoofBundle.tokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [spoofBundle],
          maxFeeAtoms: '800000',
        },
      });
      const shortSpoof = `${spoofBundle.tokenId.slice(0, 10)}…${spoofBundle.tokenId.slice(-8)}`;
      assert.equal(res.heading, `Buy 5 XPI (${shortSpoof}) for 5 XPI`);
      assert.match(res.mainHtml, new RegExp(`\\+5 XPI \\(${shortSpoof}\\)`));
    }
  });
});

test('D3 security: refuses misleading headlines for foreign-controlled, fake, or invalid contracts (W1-W8)', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const stdRules = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const stdRulesRoot = stdRules.policy.root;
    const attackerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(42)));
    const attackerPayout = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(attackerPub))),
    );
    const otherIssuerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(55)));

    const artNftBundle = buildLotusTokenMetadataBundle(compileContract, {
      issuer: otherIssuerPub,
      transferRulesRoot: stdRulesRoot,
      metadata: { standard: 'LRC-721', name: 'Art #1', symbol: 'ART1', decimals: 0 },
    });
    const realWkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
      issuer: otherIssuerPub,
      transferRulesRoot: stdRulesRoot,
      metadata: { name: 'Walk Token', ticker: 'WK', decimals: 4 },
    });
    const fakeWkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
      issuer: attackerPub,
      transferRulesRoot: stdRulesRoot,
      metadata: { name: 'Walk Token', ticker: 'WK', decimals: 4 },
    });
    assert.notEqual(realWkBundle.tokenId, fakeWkBundle.tokenId);

    // W1: Offer-make with attacker as maker & maker_payout (and split-ownership variants)
    //     MUST fall back to "Lock funds in a contract", NEVER "Lock 2 XPI in an offer".
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        tokenCoins: [{ value: 400_000n, tokenId: realWkBundle.tokenId, transferRulesRoot: stdRulesRoot }],
      });

      const foreignBothOffer = compileRealLimitOrder(compileContract, {
        maker: attackerPub,
        makerPayout: attackerPayout,
        quoteToken: artNftBundle.tokenId,
        quoteRules: stdRulesRoot,
        priceNum: 1n,
        priceDen: 2_000_000n,
        minFill: 2_000_000n,
      });
      const r1 = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignBothOffer,
          method: 'fill',
          args: {},
          outputs: [{ value: '2000000', branches: [foreignBothOffer.policy.root], paths: [[0]] }],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r1.heading,
        'Lock funds in a contract',
        `W1 foreign maker+payout offer: expected "Lock funds in a contract", got "${r1.heading}"`,
      );

      // Split ownership: maker = wallet, maker_payout = attacker (filler pays attacker!)
      const foreignPayoutOffer = compileRealLimitOrder(compileContract, {
        maker: originPubHex,
        makerPayout: attackerPayout,
        quoteToken: artNftBundle.tokenId,
        quoteRules: stdRulesRoot,
        priceNum: 1n,
        priceDen: 2_000_000n,
        minFill: 2_000_000n,
      });
      const r1b = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignPayoutOffer,
          method: 'fill',
          args: {},
          outputs: [{ value: '2000000', branches: [foreignPayoutOffer.policy.root], paths: [[0]] }],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r1b.heading,
        'Lock funds in a contract',
        `W1 foreign maker_payout offer: expected "Lock funds in a contract", got "${r1b.heading}"`,
      );

      // Split ownership: maker = attacker, maker_payout = wallet (attacker can cancel and steal!)
      const foreignMakerOnlyOffer = compileRealLimitOrder(compileContract, {
        maker: attackerPub,
        makerPayout: originHolderRoot,
        quoteToken: artNftBundle.tokenId,
        quoteRules: stdRulesRoot,
        priceNum: 1n,
        priceDen: 2_000_000n,
        minFill: 2_000_000n,
      });
      const r1c = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignMakerOnlyOffer,
          method: 'fill',
          args: {},
          outputs: [{ value: '2000000', branches: [foreignMakerOnlyOffer.policy.root], paths: [[0]] }],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r1c.heading,
        'Lock funds in a contract',
        `W1 foreign maker key offer: expected "Lock funds in a contract", got "${r1c.heading}"`,
      );

      // Hostile quote_rules = attacker branch root (locks filled quote coins under attacker!)
      const foreignRulesOffer = compileRealLimitOrder(compileContract, {
        maker: originPubHex,
        makerPayout: originHolderRoot,
        quoteToken: artNftBundle.tokenId,
        quoteRules: attackerPayout,
        priceNum: 1n,
        priceDen: 2_000_000n,
        minFill: 2_000_000n,
      });
      const r1d = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignRulesOffer,
          method: 'fill',
          args: {},
          outputs: [{ value: '2000000', branches: [foreignRulesOffer.policy.root], paths: [[0]] }],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r1d.heading,
        'Lock funds in a contract',
        `W1 attacker quote_rules offer: expected "Lock funds in a contract", got "${r1d.heading}"`,
      );

      // Foreign-maker sell order locking 40 WK must NOT say "Lock 40 WK in a sell order"
      const foreignSellOrder = compileRealLimitOrder(compileContract, {
        maker: attackerPub,
        makerPayout: attackerPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 10n,
        priceDen: 1n,
        minFill: 100_000n,
      });
      const r1e = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignSellOrder,
          method: 'fill',
          args: {},
          outputs: [
            {
              value: '400000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, realWkBundle.tokenId),
              branches: [stdRulesRoot, foreignSellOrder.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [realWkBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r1e.heading,
        'Lock funds in a contract',
        `W1 foreign sell order: expected "Lock funds in a contract", got "${r1e.heading}"`,
      );
    }

    // W2: Listing victim's NFT in real NftAuctionLc2 with attacker seller_pubkey/seller_payout
    //     (or non-zero stateRoot) MUST say "Lock funds in a contract", NEVER "Put 1 Art #1 up for auction".
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [10_000_000n],
        tokenCoins: [{ value: 1n, tokenId: artNftBundle.tokenId, transferRulesRoot: stdRulesRoot }],
      });

      const foreignSellerAuction = compileRealAuction(compileContract, {
        sellerPub: attackerPub,
        sellerPayout: attackerPayout,
        nftToken: artNftBundle.tokenId,
        nftRules: stdRulesRoot,
      });
      const r2 = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignSellerAuction,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artNftBundle.tokenId),
              branches: [stdRulesRoot, foreignSellerAuction.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r2.heading,
        'Lock funds in a contract',
        `W2 foreign seller auction list: expected "Lock funds in a contract", got "${r2.heading}"`,
      );

      // Split seller ownership: wallet cancel key, attacker payout root
      const foreignPayoutAuction = compileRealAuction(compileContract, {
        sellerPub: originPubHex,
        sellerPayout: attackerPayout,
        nftToken: artNftBundle.tokenId,
        nftRules: stdRulesRoot,
      });
      const r2b = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: foreignPayoutAuction,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artNftBundle.tokenId),
              branches: [stdRulesRoot, foreignPayoutAuction.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r2b.heading,
        'Lock funds in a contract',
        `W2 foreign seller_payout auction list: expected "Lock funds in a contract", got "${r2b.heading}"`,
      );

      // Honest seller, but invalid auction terms (reserve_price == 0) would brick every bid!
      const badReserveAuction = compileRealAuction(compileContract, {
        sellerPub: originPubHex,
        sellerPayout: originHolderRoot,
        nftToken: artNftBundle.tokenId,
        nftRules: stdRulesRoot,
        reservePrice: 0n,
      });
      const r2c = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: badReserveAuction,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artNftBundle.tokenId),
              branches: [stdRulesRoot, badReserveAuction.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r2c.heading,
        'Lock funds in a contract',
        `W2 zero-reserve auction list: expected "Lock funds in a contract", got "${r2c.heading}"`,
      );
    }

    // W3: Fake contract named NftAuctionLc2 holding NO NFT, fake contract with backdoor,
    //     and REAL NftAuctionLc2 with foreign new_bidder -> NEVER "Bid 6 XPI on Art #1".
    {
      const fakeNoNftArt = compileContract(FAKE_AUCTION_NO_NFT_SOURCE, {
        contract: 'NftAuctionLc2',
        bindings: {
          NftAuctionLc2: {
            seller_pubkey: attackerPub,
            seller_payout: attackerPayout,
            nft_token: artNftBundle.tokenId,
            reserve_price: 1_000_000n,
          },
        },
      });
      const fakeSeedTxid = 'd1'.repeat(32);
      const fakeSeedRpc = wireTxidToRpcHex(fakeSeedTxid);
      const txOutputsByTxid = new Map([
        [
          fakeSeedTxid,
          [
            {
              outIdx: 0,
              value: 100_000n,
              branches: [fakeNoNftArt.policy.root],
              paths: [[0]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const r3a = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: fakeNoNftArt,
          method: 'bid',
          args: {},
          contractInputs: [
            {
              prevTxid: fakeSeedRpc,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0],
                witnesses: [{ artifact: fakeNoNftArt, method: 'bid', args: {} }],
              },
            },
          ],
          outputs: [{ value: '6000000', branches: [fakeNoNftArt.policy.root], paths: [[0]] }],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        r3a.heading,
        'Lock funds in a contract',
        `W3 fake auction bid (no NFT): expected "Lock funds in a contract", got "${r3a.heading}"`,
      );

      // W3b: Fake NftAuctionLc2 that DOES hold Art #1, but uses non-canonical backdoor bytecode
      const fakeBackdoorArt = compileContract(FAKE_AUCTION_BACKDOOR_SOURCE, {
        contract: 'NftAuctionLc2',
        bindings: {
          NftAuctionLc2: {
            seller_pubkey: attackerPub,
            seller_payout: attackerPayout,
            nft_token: artNftBundle.tokenId,
            nft_rules: stdRulesRoot,
            auction_kind: 0n,
            start_price: 5_000_000n,
            reserve_price: 5_000_000n,
            min_increment: 1_000_000n,
            start_time: 1_700_000_000n,
            end_time: 1_700_086_400n,
            settle_delay: 1n,
          },
        },
      });
      const backdoorTxid = 'd2'.repeat(32);
      txOutputsByTxid.set(backdoorTxid, [
        {
          outIdx: 0,
          value: 1n,
          tokenId: artNftBundle.tokenId,
          branches: [stdRulesRoot, fakeBackdoorArt.policy.root],
          paths: [[0, 1]],
          spent: false,
        },
      ]);
      const backdoorBidArgs = {
        prev_bid: '0',
        prev_bidder: '00'.repeat(32),
        new_bid: '6000000',
        new_bidder: originHolderRoot,
      };
      const r3b = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: fakeBackdoorArt,
          method: 'bid',
          args: backdoorBidArgs,
          contractInputs: [
            {
              prevTxid: wireTxidToRpcHex(backdoorTxid),
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: fakeBackdoorArt, method: 'bid', args: backdoorBidArgs },
                ],
              },
            },
          ],
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artNftBundle.tokenId),
              branches: [stdRulesRoot, fakeBackdoorArt.policy.root],
              paths: [[0, 1]],
            },
            {
              value: '6000000',
              branches: [fakeBackdoorArt.policy.root],
              paths: [[0]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        r3b.heading,
        'Lock funds in a contract',
        `W3b fake backdoor auction bid: expected "Lock funds in a contract", got "${r3b.heading}"`,
      );

      // W3c: REAL NftAuctionLc2 holding REAL Art #1, but new_bidder is the ATTACKER (attacker gets NFT/refund!)
      const realSellerAuction = compileRealAuction(compileContract, {
        sellerPub: attackerPub,
        sellerPayout: attackerPayout,
        nftToken: artNftBundle.tokenId,
        nftRules: stdRulesRoot,
      });
      const realNftTxid = 'd3'.repeat(32);
      txOutputsByTxid.set(realNftTxid, [
        {
          outIdx: 0,
          value: 1n,
          tokenId: artNftBundle.tokenId,
          branches: [stdRulesRoot, realSellerAuction.policy.root],
          paths: [[0, 1]],
          spent: false,
        },
      ]);
      const stolenBidderArgs = {
        prev_bid: '0',
        prev_bidder: '00'.repeat(32),
        new_bid: '6000000',
        new_bidder: attackerPayout,
      };
      const stolenNextState = auctionStateHash(6_000_000n, attackerPayout);
      const r3c = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: realSellerAuction,
          method: 'bid',
          args: stolenBidderArgs,
          lock: AUCTION_MTP_LOCK,
          contractInputs: [
            {
              prevTxid: wireTxidToRpcHex(realNftTxid),
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: realSellerAuction, method: 'bid', args: stolenBidderArgs },
                ],
              },
            },
          ],
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artNftBundle.tokenId),
              branches: [stdRulesRoot, realSellerAuction.policy.root],
              paths: [[0, 1]],
              stateRoot: stolenNextState,
            },
            {
              value: '6000000',
              branches: [realSellerAuction.policy.root],
              paths: [[0]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        r3c.heading,
        'Lock funds in a contract',
        `W3c real auction bid with foreign new_bidder: expected "Lock funds in a contract", got "${r3c.heading}"`,
      );
      // The 6 XPI go into the auction that the call runs: that is not somebody else.
      assert.doesNotMatch(r3c.mainHtml, /Goes to someone else/);
    }

    // W7: Honest seller listing 2 WK (20,000 atoms) or 2 NFT units in real NftAuctionLc2
    //     (where every method requires value == 1 so coins would be stuck forever!)
    //     MUST say "Lock funds in a contract", NEVER "Put 2 WK up for auction".
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [10_000_000n],
        tokenCoins: [
          { value: 20_000n, tokenId: realWkBundle.tokenId, transferRulesRoot: stdRulesRoot },
          { value: 2n, tokenId: artNftBundle.tokenId, transferRulesRoot: stdRulesRoot },
        ],
      });
      const wkAuction = compileRealAuction(compileContract, {
        sellerPub: originPubHex,
        sellerPayout: originHolderRoot,
        nftToken: realWkBundle.tokenId,
        nftRules: stdRulesRoot,
      });
      const r7a = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: wkAuction,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '20000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, realWkBundle.tokenId),
              branches: [stdRulesRoot, wkAuction.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [realWkBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r7a.heading,
        'Lock funds in a contract',
        `W7 listing 2 WK (20,000 atoms) in NftAuctionLc2: expected "Lock funds in a contract", got "${r7a.heading}"`,
      );

      const twoNftAuction = compileRealAuction(compileContract, {
        sellerPub: originPubHex,
        sellerPayout: originHolderRoot,
        nftToken: artNftBundle.tokenId,
        nftRules: stdRulesRoot,
      });
      const r7b = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: twoNftAuction,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '2',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artNftBundle.tokenId),
              branches: [stdRulesRoot, twoNftAuction.policy.root],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [artNftBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r7b.heading,
        'Lock funds in a contract',
        `W7 listing 2 NFT units in NftAuctionLc2: expected "Lock funds in a contract", got "${r7b.heading}"`,
      );
    }

    // W4 & W8: Look-alike WK token ID must be visible in main body (outside Details),
    //          AND > 64 tokenMetadata entries must NOT be rejected.
    {
      const fakeOrder = compileRealLimitOrder(compileContract, {
        maker: attackerPub,
        makerPayout: attackerPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 10n,
        priceDen: 1n,
        minFill: 100_000n,
      });
      const wireFakeTxid = 'f4'.repeat(32);
      const txOutputsByTxid = new Map([
        [
          wireFakeTxid,
          [
            {
              outIdx: 0,
              value: 400_000n,
              tokenId: fakeWkBundle.tokenId,
              branches: [stdRulesRoot, fakeOrder.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const manyMetadata = [
        ...Array.from({ length: 69 }, (_, i) => ({
          tokenId: (i + 1).toString(16).padStart(64, '0'),
          metadata: { name: `Ignored ${i}`, symbol: 'IGN', decimals: 0 },
        })),
        fakeWkBundle,
      ];
      const r4 = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: fakeOrder,
          method: 'fill',
          args: fillArgs,
          contractInputs: [
            {
              prevTxid: wireTxidToRpcHex(wireFakeTxid),
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: fakeOrder, method: 'fill', args: fillArgs },
                ],
              },
            },
          ],
          outputs: [
            { value: '4000000', branches: [attackerPayout], paths: [[0]] },
            {
              value: '400000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, fakeWkBundle.tokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: manyMetadata,
          maxFeeAtoms: '800000',
        },
      });
      const fakeShortId = `${fakeWkBundle.tokenId.slice(0, 10)}…${fakeWkBundle.tokenId.slice(-8)}`;
      assert.equal(r4.heading, 'Buy 40 WK for 4 XPI');
      assert.ok(
        r4.mainHtml.includes(fakeShortId),
        `W4 look-alike WK: main approval body (outside Details) must show short token ID ${fakeShortId}, got: ${r4.mainHtml}`,
      );
    }

    // W5: Fungible WK buy order with price_num=1 and min_fill=price_den MUST say "a buy order", NOT "an offer";
    //     Mixed bid + cancel must say "Approve contract transaction", NEVER "Buy 1 Art #2 for 6 XPI".
    {
      const { wallet, originPubHex, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
      });
      const wkBuyOrder = compileRealLimitOrder(compileContract, {
        maker: originPubHex,
        makerPayout: originHolderRoot,
        quoteToken: realWkBundle.tokenId,
        quoteRules: stdRulesRoot,
        priceNum: 1n,
        priceDen: 2_000_000n,
        minFill: 2_000_000n,
      });
      const r5a = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: wkBuyOrder,
          method: 'fill',
          args: {},
          outputs: [{ value: '2000000', branches: [wkBuyOrder.policy.root], paths: [[0]] }],
          tokenMetadata: [realWkBundle],
          maxFeeAtoms: '400000',
        },
      });
      assert.equal(
        r5a.heading,
        'Lock 2 XPI in a buy order',
        `W5 fungible WK buy order: expected "Lock 2 XPI in a buy order", got "${r5a.heading}"`,
      );

      // W5b: Mixed fake auction A bid (6 XPI out) + real auction B cancel (+1 Art #2)
      //      MUST say "Approve contract transaction", NEVER "Buy 1 Art #2 for 6 XPI".
      const art2Bundle = buildLotusTokenMetadataBundle(compileContract, {
        issuer: otherIssuerPub,
        transferRulesRoot: stdRulesRoot,
        metadata: { standard: 'LRC-721', name: 'Art #2', symbol: 'ART2', decimals: 0 },
      });
      const fakeA = compileContract(FAKE_AUCTION_NO_NFT_SOURCE, {
        contract: 'NftAuctionLc2',
        bindings: {
          NftAuctionLc2: {
            seller_pubkey: attackerPub,
            seller_payout: attackerPayout,
            nft_token: artNftBundle.tokenId,
            reserve_price: 1_000_000n,
          },
        },
      });
      const fakeB = compileContract(FAKE_AUCTION_NO_NFT_SOURCE, {
        contract: 'NftAuctionLc2',
        bindings: {
          NftAuctionLc2: {
            seller_pubkey: originPubHex,
            seller_payout: originHolderRoot,
            nft_token: art2Bundle.tokenId,
            reserve_price: 1_000_000n,
          },
        },
      });
      const wireMixA = 'a1'.repeat(32);
      const wireMixB = 'a2'.repeat(32);
      const mixTxOutputs = new Map([
        [
          wireMixA,
          [
            {
              outIdx: 0,
              value: 100_000n,
              branches: [fakeA.policy.root],
              paths: [[0]],
              spent: false,
            },
          ],
        ],
        [
          wireMixB,
          [
            {
              outIdx: 0,
              value: 1n,
              tokenId: art2Bundle.tokenId,
              branches: [stdRulesRoot, fakeB.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const mixEnv = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid: mixTxOutputs,
      });
      const r5b = await captureAndRenderApproval({
        ...mods,
        wallet: mixEnv.wallet,
        originSigner: mixEnv.originSigner,
        intent: {
          kind: 'contractCall',
          artifact: fakeA,
          method: 'bid',
          args: {},
          contractInputs: [
            {
              prevTxid: wireTxidToRpcHex(wireMixA),
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0],
                witnesses: [{ artifact: fakeA, method: 'bid', args: {} }],
              },
            },
            {
              prevTxid: wireTxidToRpcHex(wireMixB),
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: fakeB, method: 'cancel', args: { sig: null } },
                ],
              },
            },
          ],
          outputs: [
            { value: '6000000', branches: [fakeA.policy.root], paths: [[0]] },
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, art2Bundle.tokenId),
              branches: [stdRulesRoot, mixEnv.firstRoot],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [artNftBundle, art2Bundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        r5b.heading,
        'Approve contract transaction',
        `W5 mixed bid+cancel: expected "Approve contract transaction", got "${r5b.heading}"`,
      );
    }

    // W6: Native currency look-alike tickers ("XPl", "Lotus", Cyrillic "ХРІ") disambiguated,
    //     and wallet's own Chronik metadata takes priority over page-supplied bundle.
    {
      const lookalikes = [
        { name: 'Spoof L', ticker: 'XPl' },
        { name: 'Spoof Lotus', ticker: 'Lotus' },
        { name: 'Spoof Cyrillic', ticker: 'ХРІ' },
      ];
      for (const spec of lookalikes) {
        const bundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
          issuer: attackerPub,
          transferRulesRoot: stdRulesRoot,
          metadata: { name: spec.name, ticker: spec.ticker, decimals: 6 },
        });
        const order = compileRealLimitOrder(compileContract, {
          maker: attackerPub,
          makerPayout: attackerPayout,
          quoteToken: '00'.repeat(32),
          quoteRules: '00'.repeat(32),
          priceNum: 1n,
          priceDen: 1n,
          minFill: 1_000_000n,
        });
        const wireTxid = 'e' + lookalikes.indexOf(spec).toString(16).padStart(63, '0');
        const txOutputsByTxid = new Map([
          [
            wireTxid,
            [
              {
                outIdx: 0,
                value: 5_000_000n,
                tokenId: bundle.tokenId,
                branches: [stdRulesRoot, order.policy.root],
                paths: [[0, 1]],
                spent: false,
              },
            ],
          ],
        ]);
        const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
          nativeCoins: [20_000_000n],
          txOutputsByTxid,
        });
        const fillArgs = { fill_amount: '5000000', payout_idx: '0', remainder_idx: '1' };
        const res = await captureAndRenderApproval({
          ...mods,
          wallet,
          originSigner,
          intent: {
            kind: 'contractCall',
            artifact: order,
            method: 'fill',
            args: fillArgs,
            contractInputs: [
              {
                prevTxid: wireTxidToRpcHex(wireTxid),
                prevIndex: 0,
                sequence: 0xffffffff,
                spend: {
                  path: [0, 1],
                  witnesses: [
                    { artifact: stdRules, method: 'transfer', args: {} },
                    { artifact: order, method: 'fill', args: fillArgs },
                  ],
                },
              },
            ],
            outputs: [
              { value: '5000000', branches: [attackerPayout], paths: [[0]] },
              {
                value: '5000000',
                asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, bundle.tokenId),
                branches: [stdRulesRoot, firstRoot],
                paths: [[0, 1]],
              },
            ],
            tokenMetadata: [bundle],
            maxFeeAtoms: '800000',
          },
        });
        const shortId = `${bundle.tokenId.slice(0, 10)}…${bundle.tokenId.slice(-8)}`;
        assert.equal(
          res.heading,
          `Buy 5 ${spec.ticker} (${shortId}) for 5 XPI`,
          `W6 look-alike ticker ${spec.ticker}: expected disambiguated heading, got "${res.heading}"`,
        );
      }

      // Chronik metadata priority: Chronik says "NODEWK" (4 dec), page bundle says "WK" (4 dec) -> Chronik wins!
      const priorityOrder = compileRealLimitOrder(compileContract, {
        maker: attackerPub,
        makerPayout: attackerPayout,
        quoteToken: '00'.repeat(32),
        quoteRules: '00'.repeat(32),
        priceNum: 10n,
        priceDen: 1n,
        minFill: 100_000n,
      });
      const wirePrioTxid = 'f9'.repeat(32);
      const txOutputsByTxid = new Map([
        [
          wirePrioTxid,
          [
            {
              outIdx: 0,
              value: 400_000n,
              tokenId: realWkBundle.tokenId,
              branches: [stdRulesRoot, priorityOrder.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const assetMetadataById = new Map([
        [realWkBundle.tokenId, { name: 'Chronik Walk', symbol: 'NODEWK', decimals: 4 }],
      ]);
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
        assetMetadataById,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const rPrio = await captureAndRenderApproval({
        ...mods,
        wallet,
        originSigner,
        intent: {
          kind: 'contractCall',
          artifact: priorityOrder,
          method: 'fill',
          args: fillArgs,
          contractInputs: [
            {
              prevTxid: wireTxidToRpcHex(wirePrioTxid),
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: priorityOrder, method: 'fill', args: fillArgs },
                ],
              },
            },
          ],
          outputs: [
            { value: '4000000', branches: [attackerPayout], paths: [[0]] },
            {
              value: '400000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, realWkBundle.tokenId),
              branches: [stdRulesRoot, firstRoot],
              paths: [[0, 1]],
            },
          ],
          tokenMetadata: [realWkBundle],
          maxFeeAtoms: '800000',
        },
      });
      assert.equal(
        rPrio.heading,
        'Buy 40 NODEWK for 4 XPI',
        `W6 Chronik priority: expected wallet Chronik symbol NODEWK to win over page bundle, got "${rPrio.heading}"`,
      );

      // W6 sanitizer: invisible NBSP / RTL / whitespace in symbol must be dropped.
      const { sanitizeVerifiedTokenMetadata } = await import(
        '@givelotus/browser-connect/wallet'
      );
      assert.equal(sanitizeVerifiedTokenMetadata({ name: 'Bad', symbol: 'XPI\u00a0', decimals: 6 })?.symbol, undefined);
      assert.equal(sanitizeVerifiedTokenMetadata({ name: 'Bad\u202eSpoof', symbol: 'BAD', decimals: 6 })?.name, undefined);
    }
  });
});

test('D3 terms: the approval screen shows the price, the token and every loss, and no token name can change its words', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const stdRules = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const rules = stdRules.policy.root;
    const ZERO = '00'.repeat(32);
    const strangerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    const strangerPayout = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(strangerPub))),
    );
    const bundleOf = (metadata) =>
      buildLotusTokenMetadataBundle(compileContract, { issuer: strangerPub, transferRulesRoot: rules, metadata });
    const art = bundleOf({ standard: 'LRC-721', name: 'Art #1', symbol: 'ART1', decimals: 0 });
    const junk = bundleOf({ standard: 'LRC-721', name: 'Junk', symbol: 'JUNK', decimals: 0 });
    const wk = bundleOf({ standard: 'LRC-20', name: 'Walk Token', symbol: 'WK', decimals: 4 });
    const short = (id) => `${id.slice(0, 10)}…${id.slice(-8)}`;
    const caip = (id) => formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, id);
    const textOf = (html) => html.replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean).join(' | ');
    const shows = (res, label, value) =>
      assert.ok(
        textOf(res.mainHtml).includes(`${label} | ${value}`),
        `D3 terms: expected "${label}: ${value}" on the screen, got: ${textOf(res.mainHtml)}`,
      );
    const auctionOf = (own, terms) =>
      compileContract(NFT_AUCTION_LC2_SOURCE, {
        contract: 'NftAuctionLc2',
        bindings: {
          NftAuctionLc2: {
            seller_pubkey: own.originPubHex, seller_payout: own.originHolderRoot, nft_token: art.tokenId, nft_rules: rules,
            auction_kind: 0n, start_price: 5_000_000n, reserve_price: 5_000_000n, min_increment: 1_000_000n,
            start_time: 1_700_000_000n, end_time: 1_700_086_400n, settle_delay: 1n, ...terms,
          },
        },
      });

    const own = await createFundedWallet(mods, {
      nativeCoins: [20_000_000n],
      tokenCoins: [
        { value: 400_000n, tokenId: wk.tokenId, transferRulesRoot: rules },
        { value: 1n, tokenId: art.tokenId, transferRulesRoot: rules },
      ],
    });
    const lock = (artifact, value, bundles, tokenId, memo) =>
      captureAndRenderApproval({
        ...mods, wallet: own.wallet, originSigner: own.originSigner,
        intent: {
          kind: 'contractCall', artifact, method: artifact.methods[0].name, args: {},
          outputs: [tokenId
            ? { value, asset: caip(tokenId), branches: [rules, artifact.policy.root], paths: [[0, 1]] }
            : { value, branches: [artifact.policy.root], paths: [[0]] }],
          tokenMetadata: bundles, maxFeeAtoms: '800000', ...(memo ? { memo } : {}),
        },
      });
    const order = (quoteToken, priceNum, priceDen, minFill) =>
      compileRealLimitOrder(compileContract, {
        maker: own.originPubHex, makerPayout: own.originHolderRoot, quoteToken,
        quoteRules: quoteToken === ZERO ? ZERO : rules, priceNum, priceDen, minFill,
      });

    // 1. The page says 4 XPI, the order sells for 0.02 XPI.
    const cheap = await lock(order(ZERO, 1n, 20n, 400_000n), '400000', [wk], wk.tokenId, 'Sell 40 WK for 4 XPI');
    assert.equal(cheap.heading, 'Lock 40 WK in a sell order');
    shows(cheap, 'You get when all of it is taken', '0.02 XPI');
    shows(cheap, 'Note from the site', 'Sell 40 WK for 4 XPI');

    // 2. The page says Art #1, the offer takes a worthless token.
    const offer = await lock(order(junk.tokenId, 1n, 2_000_000n, 2_000_000n), '2000000', [junk], null, 'Offer 2 XPI for Art #1');
    assert.equal(offer.heading, 'Lock 2 XPI in an offer');
    shows(offer, 'You get when all of it is taken', '1 Junk');
    shows(offer, 'ID of the token you get', short(junk.tokenId));

    // 3. A buy order for a token nobody knows, and a price that rounds: the covenant rounds up.
    const unknown = await lock(order('ab'.repeat(32), 1n, 3n, 1n), '2000000', [], null);
    shows(unknown, 'You get when all of it is taken', `666,667 units of ${short('ab'.repeat(32))}`);

    // 4. Auctions of both kinds.
    const dutch = await lock(auctionOf(own, { auction_kind: 1n, start_price: 90_000_000n, reserve_price: 20_000n }), '1', [art], art.tokenId);
    assert.equal(dutch.heading, 'Put 1 Art #1 up for auction');
    shows(dutch, 'Price at the start', '90 XPI');
    shows(dutch, 'Lowest price you may get', '0.02 XPI');
    shows(dutch, 'Lowest price is reached', '2023-11-15 22:13 UTC');
    const english = await lock(auctionOf(own, { settle_delay: 65_535n, end_time: 1n << 55n }), '1', [art], art.tokenId);
    shows(english, 'Lowest price you may get', '5 XPI');
    shows(english, 'Ends', 'after the year 9999');
    shows(english, 'Paid out after the last bid stood for', '389 days');

    // 5. A bid names its NFT by ID: another token can have the same name.
    const nftCoin = (auction) => ({
      outIdx: 0, value: 1n, tokenId: art.tokenId, branches: [rules, auction.policy.root], paths: [[0, 1]], spent: false,
    });
    const spendNft = (txid, auction, method, args) => [{
      prevTxid: wireTxidToRpcHex(txid), prevIndex: 0, sequence: 0xffffffff,
      spend: { path: [0, 1], witnesses: [
        { artifact: stdRules, method: 'transfer', args: {} },
        { artifact: auction, method, args },
      ] },
    }];
    {
      const auction = auctionOf({ originPubHex: strangerPub, originHolderRoot: strangerPayout });
      const txid = 'e1'.repeat(32);
      const { wallet, originHolderRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n], txOutputsByTxid: new Map([[txid, [nftCoin(auction)]]]),
      });
      const args = { prev_bid: '0', prev_bidder: ZERO, new_bid: '6000000', new_bidder: originHolderRoot };
      const bid = await captureAndRenderApproval({
        ...mods, wallet, originSigner,
        intent: {
          kind: 'contractCall', artifact: auction, method: 'bid', args, lock: AUCTION_MTP_LOCK,
          contractInputs: spendNft(txid, auction, 'bid', args),
          outputs: [
            { value: '1', asset: caip(art.tokenId), branches: [rules, auction.policy.root], paths: [[0, 1]], stateRoot: auctionStateHash(6_000_000n, originHolderRoot) },
            { value: '6000000', branches: [auction.policy.root], paths: [[0]] },
          ],
          tokenMetadata: [art], maxFeeAtoms: '900000',
        },
      });
      assert.equal(bid.heading, 'Bid 6 XPI on Art #1');
      shows(bid, 'NFT ID', short(art.tokenId));
      shows(bid, 'Ends', '2023-11-15 22:13 UTC');
    }

    // 6. A cancel with no output for the NFT destroys it.
    {
      const auction = auctionOf(own);
      const txid = 'e2'.repeat(32);
      const { wallet, firstRoot, originSigner } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n], txOutputsByTxid: new Map([[txid, [nftCoin(auction)]]]),
      });
      const cancel = (outputs) => captureAndRenderApproval({
        ...mods, wallet, originSigner,
        intent: {
          kind: 'contractCall', artifact: auction, method: 'cancel', args: { seller_sig: null },
          contractInputs: spendNft(txid, auction, 'cancel', { seller_sig: null }),
          outputs, tokenMetadata: [art], maxFeeAtoms: '900000',
        },
      });
      const lost = await cancel([{ value: '20000', branches: [firstRoot], paths: [[0]] }]);
      shows(lost, 'Destroyed for ever', `1 Art #1 (${short(art.tokenId)})`);
      const back = await cancel([{ value: '1', asset: caip(art.tokenId), branches: [rules, firstRoot], paths: [[0, 1]] }]);
      assert.equal(back.heading, 'Cancel auction and reclaim 1 Art #1');
      assert.doesNotMatch(back.mainHtml, /Destroyed/);
    }

    // 7. Names that look like XPI or like an amount are quoted, with the ID.
    for (const [name, shown] of [
      ['XPI\u{fe0f}', '“\u2068XPI\u{fe0f}\u2069”'],
      ['\u{1d417}\u{1d40f}\u{1d408}', '“\u2068\u{1d417}\u{1d40f}\u{1d408}\u2069”'],
      ['000 WK', '“000 WK”'],
      ['Art #1 for 900 XPI', '“Art #1 for 900 XPI”'],
    ]) {
      const spoof = bundleOf({ standard: 'LRC-721', name, symbol: 'SPOOF', decimals: 0 });
      const res = await lock(order(spoof.tokenId, 1n, 2_000_000n, 2_000_000n), '2000000', [spoof], null);
      shows(res, 'You get when all of it is taken', `1 ${shown} (${short(spoof.tokenId)})`);
    }
  });
});

test('D3 rest: the approval screen says what stays for sale, what goes to a stranger, what is destroyed and the step between bids', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const rules = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules', bindings: { StandardTransferRules: {} },
    }).policy.root;
    const ZERO = '00'.repeat(32);
    const strangerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    const strangerRoot = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(strangerPub))));
    const wk = buildLotusTokenMetadataBundle(compileContract, {
      issuer: strangerPub, transferRulesRoot: rules, metadata: { standard: 'LRC-20', name: 'Walk Token', symbol: 'WK', decimals: 4 },
    });
    const art = buildLotusTokenMetadataBundle(compileContract, {
      issuer: strangerPub, transferRulesRoot: rules, metadata: { standard: 'LRC-721', name: 'Art #1', symbol: 'ART1', decimals: 0 },
    });
    const wkAsset = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, wk.tokenId);
    const wkId = `${wk.tokenId.slice(0, 10)}…${wk.tokenId.slice(-8)}`;
    const textOf = (html) => html.replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean).join(' | ');
    const shows = (res, label, value) =>
      assert.ok(
        textOf(res.mainHtml).includes(`${label} | ${value}`),
        `D3 rest: expected "${label}: ${value}" on the screen, got: ${textOf(res.mainHtml)}`,
      );
    const txid = 'e3'.repeat(32);
    // The order needs the user's own key, so the wallet is made first and its coins are filled in after.
    const coins = new Map([[txid, []]]);
    const { wallet, originSigner, originPubHex, originHolderRoot, firstRoot } = await createFundedWallet(mods, {
      nativeCoins: [200_000_000n],
      tokenCoins: [
        { value: 4_000_000n, tokenId: wk.tokenId, transferRulesRoot: rules },
        { value: 1n, tokenId: art.tokenId, transferRulesRoot: rules },
      ],
      txOutputsByTxid: coins,
    });
    const order = (quoteToken, priceNum, priceDen, maker = originPubHex, makerPayout = originHolderRoot) =>
      compileRealLimitOrder(compileContract, {
        maker, makerPayout, quoteToken, quoteRules: quoteToken === ZERO ? ZERO : rules, priceNum, priceDen, minFill: 1n,
      });
    const ask = (intent) => captureAndRenderApproval({
      ...mods, wallet, originSigner, intent: { kind: 'contractCall', tokenMetadata: [wk, art], maxFeeAtoms: '900000', ...intent },
    });
    const wkOut = (value, root, extra = {}) => ({ value, asset: wkAsset, branches: [rules, root], paths: [[0, 1]], ...extra });
    const xpiOut = (value, root) => ({ value, branches: [root], paths: [[0]] });

    // 1. A cancel that puts 39 of 40 WK back on sale. Mined on regtest: a stranger bought them.
    const sell = order(ZERO, 1n, 20n);
    const transfer = { artifact: compileContract(STANDARD_TRANSFER_RULES_SOURCE, { contract: 'StandardTransferRules', bindings: { StandardTransferRules: {} } }), method: 'transfer', args: {} };
    coins.set(txid, [
      { outIdx: 0, value: 400_000n, tokenId: wk.tokenId, branches: [rules, sell.policy.root], paths: [[0, 1]], spent: false },
    ]);
    const cancel = (outputs) => ask({
      artifact: sell, method: 'cancel', args: { maker_sig: null },
      contractInputs: [{ prevTxid: wireTxidToRpcHex(txid), prevIndex: 0, sequence: 0xffffffff, spend: { path: [0, 1], witnesses: [transfer, { artifact: sell, method: 'cancel', args: { maker_sig: null } }] } }],
      outputs,
    });
    const partly = await cancel([wkOut('10000', firstRoot), wkOut('390000', sell.policy.root)]);
    shows(partly, 'Not cancelled, can still be bought', `39 WK (${wkId})`);
    assert.equal(partly.heading, 'Take 1 WK out of an order');
    const whole = await cancel([wkOut('400000', firstRoot)]);
    assert.equal(whole.heading, 'Cancel order and reclaim 40 WK');
    assert.doesNotMatch(whole.mainHtml, /Not cancelled/);

    // 2. An honest order beside 100 XPI for a stranger, before or after it; and beside a burn.
    const buy = order(wk.tokenId, 400_000n, 1_000_000n);
    const fund = (outputs) => ask({ artifact: buy, method: 'fill', args: {}, outputs });
    const own = xpiOut('1000000', buy.policy.root);
    const GOES = 'Goes to someone else or to another contract';
    for (const outputs of [[own, xpiOut('100000000', strangerRoot)], [xpiOut('100000000', strangerRoot), own]]) {
      shows(await fund(outputs), GOES, '100 XPI');
    }
    shows(await fund([own, { value: '100000000', branches: [buy.policy.root, strangerRoot], paths: [[0], [1]] }]), GOES, '100 XPI');
    shows(await fund([own, wkOut('10000', strangerRoot)]), GOES, `1 WK (${wkId})`);
    shows(await fund([own, { value: '100000000', burn: true, branches: [ZERO] }]), 'Destroyed for ever', '100 XPI');
    assert.doesNotMatch((await fund([own])).mainHtml, /Goes to someone|Destroyed/);

    // 3. A step between bids that nobody can pay: the first bid at the lowest price wins.
    const auction = compileContract(NFT_AUCTION_LC2_SOURCE, {
      contract: 'NftAuctionLc2',
      bindings: {
        NftAuctionLc2: {
          seller_pubkey: originPubHex, seller_payout: originHolderRoot, nft_token: art.tokenId, nft_rules: rules,
          auction_kind: 0n, start_price: 5_000_000n, reserve_price: 5_000_000n, min_increment: 1_000_000_000_000_000n,
          start_time: 1_700_000_000n, end_time: 1_700_086_400n, settle_delay: 1n,
        },
      },
    });
    const listing = await ask({
      artifact: auction, method: 'bid', args: {},
      outputs: [{ value: '1', asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, art.tokenId), branches: [rules, auction.policy.root], paths: [[0, 1]] }],
    });
    assert.equal(listing.heading, 'Put 1 Art #1 up for auction');
    shows(listing, 'Each new bid must be higher by at least', '1,000,000,000 XPI');

    // 4. New tokens for a stranger's order.
    const theirs = order(ZERO, 1n, 1n, strangerPub, strangerRoot);
    const openMint = compileContract(`pragma edition "2026.2";
pragma optimizer "v2";
token OpenToken<salt: Int> {
  function issue(amount: Amount) {
    require(amount > salt - salt);
  }
}`, { contract: 'OpenToken', bindings: { OpenToken: { salt: 7n } } });
    const openId = openMint.policy.root;
    const openAsset = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, openId);
    const mint = await ask({
      artifact: theirs, method: 'fill', args: {}, mintInputs: [{ artifact: openMint, method: 'issue', args: {} }],
      outputs: [{ value: '10', asset: openAsset, branches: [firstRoot], paths: [[0]] }, { value: '390', asset: openAsset, branches: [theirs.policy.root], paths: [[0]] }],
    });
    const openShort = `${openId.slice(0, 10)}…${openId.slice(-8)}`;
    shows(mint, 'New tokens that go into a contract, not to you', `390 units of ${openShort}`);
    assert.equal(mint.heading, `Mint 400 units of ${openShort}`);
  });
});

test('D3 names: a token is named from the script of its own mint, as PadmaSwap sends it', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const rules = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules', bindings: { StandardTransferRules: {} },
    }).policy.root;
    const ZERO = '00'.repeat(32);
    const issuer = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    // 160 bytes of script in place of 6,500 of artifact: a request to a phone has little room.
    const proof = (metadata) => {
      const { tokenId, metadata: signed, mintArtifact } = buildPadmaSwapTokenMetadataBundle(compileContract, {
        issuer, transferRulesRoot: rules, metadata,
      });
      return { tokenId, metadata: signed, mintScript: mintArtifact.methods[0].scriptHex };
    };
    const wk = proof({ name: 'Walk Token', ticker: 'WK', decimals: 4, description: 'Läuft "gut" \u2028' });
    const art = proof({ name: 'Art #1', ticker: 'ART1', decimals: 0, collection: 'Art', kind: 'nft' });
    const { wallet, originSigner, originPubHex, originHolderRoot } = await createFundedWallet(mods, {
      nativeCoins: [200_000_000n],
      tokenCoins: [
        { value: 4_000_000n, tokenId: wk.tokenId, transferRulesRoot: rules },
        { value: 1n, tokenId: art.tokenId, transferRulesRoot: rules },
      ],
    });
    const lock = (artifact, token, value, tokenMetadata, more = {}) => captureAndRenderApproval({
      ...mods, wallet, originSigner,
      intent: {
        kind: 'contractCall', artifact, method: artifact.methods[0].name, args: {}, tokenMetadata, maxFeeAtoms: '900000',
        outputs: [{ value, asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, token), branches: [rules, artifact.policy.root], paths: [[0, 1]] }],
        ...more,
      },
    });
    const order = (minFill) => compileRealLimitOrder(compileContract, {
      maker: originPubHex, makerPayout: originHolderRoot, quoteToken: ZERO, quoteRules: ZERO, priceNum: 1n, priceDen: 1n, minFill,
    });

    const sell = await lock(order(1n), wk.tokenId, '400000', [art, wk], { orderId: 'Buy 900 XPI' });
    assert.equal(sell.heading, 'Lock 40 WK in a sell order');
    assert.match(sell.mainHtml, /You get when all of it is taken/);
    assert.match(sell.mainHtml, /Order number from the site/);
    const auction = compileContract(NFT_AUCTION_LC2_SOURCE, {
      contract: 'NftAuctionLc2',
      bindings: {
        NftAuctionLc2: {
          seller_pubkey: originPubHex, seller_payout: originHolderRoot, nft_token: art.tokenId, nft_rules: rules,
          auction_kind: 0n, start_price: 5_000_000n, reserve_price: 5_000_000n, min_increment: 1_000_000n,
          start_time: 1_700_000_000n, end_time: 1_700_086_400n, settle_delay: 1n,
        },
      },
    });
    assert.equal((await lock(auction, art.tokenId, '1', [wk, art])).heading, 'Put 1 Art #1 up for auction');

    // A page that lies about the name gets no name.
    const raw = `Lock 400,000 units of ${wk.tokenId.slice(0, 10)}…${wk.tokenId.slice(-8)} in a sell order`;
    for (const lie of [
      { ...wk, metadata: { ...wk.metadata, decimals: 2 } },
      { ...wk, metadata: { ...wk.metadata, ticker: 'XPI' } },
      { ...wk, metadata: art.metadata, mintScript: art.mintScript },
      { ...wk, mintScript: `${wk.mintScript}61` },
      { ...wk, mintScript: null },
    ]) {
      assert.equal((await lock(order(1n), wk.tokenId, '400000', [lie])).heading, raw);
    }

    // Nobody can take less than the smallest part, so an order below it promises nothing.
    const stuck = await lock(order(400_001n), wk.tokenId, '400000', [wk]);
    assert.doesNotMatch(stuck.mainHtml, /You get when all of it is taken/);
  });
});

test('D3 hidden: the approval screen names one atom of a token, a mint in a trade, the rest of a contract and no words of a stranger', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const transferArtifact = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules', bindings: { StandardTransferRules: {} },
    });
    const rules = transferArtifact.policy.root;
    const ZERO = '00'.repeat(32);
    const strangerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    const strangerRoot = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(strangerPub))));
    const wk = buildLotusTokenMetadataBundle(compileContract, {
      issuer: strangerPub, transferRulesRoot: rules, metadata: { standard: 'LRC-20', name: 'Walk Token', symbol: 'WK', decimals: 4 },
    });
    const short = (id) => `${id.slice(0, 10)}…${id.slice(-8)}`;
    const asset = (id) => formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, id);
    const txid = 'e4'.repeat(32);
    const coins = new Map([[txid, []]]);
    const { wallet, originSigner, originPubHex, firstRoot } = await createFundedWallet(mods, {
      nativeCoins: [200_000_000n], txOutputsByTxid: coins,
    });
    // Every miss is collected, so that one failure shows all of them.
    const misses = [];
    const screen = async (coin, intent) => {
      coins.set(txid, [{ outIdx: 0, spent: false, ...coin }]);
      const res = await captureAndRenderApproval({
        ...mods, wallet, originSigner,
        intent: { kind: 'contractCall', tokenMetadata: [wk], maxFeeAtoms: '4000000', ...intent },
      });
      const text = res.mainHtml.replace(/<[^>]+>/g, '\n').replaceAll('&#39;', "'").split('\n').map((s) => s.trim()).filter(Boolean).join(' | ');
      return (what, expected) => {
        if (!text.includes(expected)) misses.push(`D3 hidden, ${what}: expected "${expected}", got: ${text}`);
      };
    };
    const input = (path, witnesses) => [{ prevTxid: wireTxidToRpcHex(txid), prevIndex: 0, sequence: 0xffffffff, spend: { path, witnesses } }];
    const transfer = { artifact: transferArtifact, method: 'transfer', args: {} };
    const xpi = (value, root) => ({ value: String(value), branches: [root], paths: [[0]] });
    const token = (id, value, root) => ({ value: String(value), asset: asset(id), branches: [rules, root], paths: [[0, 1]] });

    // 1. One atom of WK in an auction. Mined on regtest: 50 XPI for 0.0001 WK, called "Walk Token" or "NFT".
    const auctionOf = (id) => compileContract(NFT_AUCTION_LC2_SOURCE, {
      contract: 'NftAuctionLc2',
      bindings: {
        NftAuctionLc2: {
          seller_pubkey: strangerPub, seller_payout: strangerRoot, nft_token: id, nft_rules: rules,
          auction_kind: 0n, start_price: 5_000_000n, reserve_price: 5_000_000n, min_increment: 1_000_000n,
          start_time: 1_700_000_000n, end_time: 1_700_086_400n, settle_delay: 1n,
        },
      },
    });
    const bidArgs = { prev_bid: '0', prev_bidder: ZERO, new_bid: '6000000', new_bidder: firstRoot };
    const bid = (tokenMetadata, id = wk.tokenId, auction = auctionOf(id)) => screen(
      { value: 1n, tokenId: id, branches: [rules, auction.policy.root], paths: [[0, 1]] },
      {
        artifact: auction, method: 'bid', args: bidArgs, tokenMetadata, lock: String((1_700_000_001n << 8n) | 2n),
        contractInputs: input([0, 1], [transfer, { artifact: auction, method: 'bid', args: bidArgs }]),
        outputs: [
          { ...token(id, 1, auction.policy.root), stateRoot: auctionStateHash(6_000_000n, firstRoot) },
          xpi(6_000_000, auction.policy.root),
        ],
      },
    );
    (await bid([wk]))('bid on one atom', 'Bid 6 XPI on 0.0001 WK');
    (await bid([]))('bid on a token without a name', `Bid 6 XPI on 1 unit of ${short(wk.tokenId)}`);

    // 2. A second mint of the user's own token, beside a purchase. Mined on regtest: 1,000,000,000 GOLD to a stranger.
    const gold = buildLotusTokenMetadataBundle(compileContract, {
      issuer: originPubHex, transferRulesRoot: rules, metadata: { standard: 'LRC-20', name: 'Gold', symbol: 'GOLD', decimals: 0 },
    });
    const theirs = compileRealLimitOrder(compileContract, {
      maker: strangerPub, makerPayout: strangerRoot, quoteToken: ZERO, quoteRules: ZERO, priceNum: 10n, priceDen: 1n, minFill: 1n,
    });
    const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
    const mint = [{ artifact: gold.mintArtifact, method: gold.mintArtifact.methods[0].name, args: { commitment: gold.metadataHash, signature: null } }];
    const buy = (extra, mintInputs) => screen(
      { value: 400_000n, tokenId: wk.tokenId, branches: [rules, theirs.policy.root], paths: [[0, 1]] },
      {
        artifact: theirs, method: 'fill', args: fillArgs, tokenMetadata: [wk, gold], ...(mintInputs ? { mintInputs } : {}),
        contractInputs: input([0, 1], [transfer, { artifact: theirs, method: 'fill', args: fillArgs }]),
        outputs: [xpi(4_000_000, strangerRoot), token(wk.tokenId, 400_000, firstRoot), ...extra],
      },
    );
    const NEW = 'New tokens that do not go to you';
    const loot = `${NEW} | 1,000,000,000 GOLD (${short(gold.tokenId)})`;
    (await buy([token(gold.tokenId, 1_000_000_000, strangerRoot)], mint))('mint to a stranger beside a purchase', loot);
    (await buy([token(gold.tokenId, 1_000_000_000, theirs.policy.root)], mint))('mint into the order of the purchase', loot);
    (await buy([token(gold.tokenId, 5, firstRoot), token(gold.tokenId, 1_000_000_000, strangerRoot)], mint))('mint of 5 to the user too', loot);
    for (const [extra, mints] of [[[], undefined], [[token(gold.tokenId, 5, firstRoot)], mint]]) {
      await buy(extra, mints).then((shows) => { const n = misses.length; shows('', NEW); assert.equal(misses.length, n + 1, 'an honest call says nothing of new tokens'); misses.pop(); });
    }

    // 3. A contract that anybody can open. The page keeps 39 of 40 WK, or 97 of 100 XPI.
    const box = compileContract(`pragma edition "2026.2";
pragma optimizer "v2";
contract Box<salt: Int> {
  function open(x: Int) {
    require(x == salt);
  }
}`, { contract: 'Box', bindings: { Box: { salt: 7n } } });
    const root = box.policy.root;
    const opened = (coin, outputs) => screen(
      { ...coin, branches: [root], paths: [[0]] },
      { artifact: box, method: 'open', args: { x: '7' }, contractInputs: input([0], [{ artifact: box, method: 'open', args: { x: '7' } }]), outputs },
    );
    const GOES = 'Goes to someone else or to another contract';
    const plain = (value, to) => ({ value: String(value), asset: asset(wk.tokenId), branches: [to], paths: [[0]] });
    (await opened({ value: 400_000n, tokenId: wk.tokenId }, [plain(10_000, firstRoot), plain(390_000, strangerRoot)]))('rest of the tokens', `${GOES} | 39 WK (${short(wk.tokenId)})`);
    (await opened({ value: 100_000_000n }, [xpi(1_000_000, firstRoot), xpi(97_000_000, strangerRoot)]))('rest of the XPI', `${GOES} | 97 XPI`);

    // 4. An own vault with an owner that can change. The page takes 1 WK out and names a stranger as
    // the next owner. Mined on regtest: the stranger took the other 39 WK, and 99 of 100 XPI.
    const vault = compileContract(`pragma edition "2026.2";
pragma optimizer "v2";
function continue_stateful_coin(token_id: TokenId, val: Int, next_state: StateRoot): Bool {
  let hdr: Bytes(8192) = cat(num2bin(41, 1), num2bin(val, 8));
  let meta: Bytes(8192) = cat(num2bin(0, 5), num2bin(1, 2));
  let tpl: Bytes(8192) = cat(cat(hdr, bytes32(token_id)), cat(meta, bytes32(next_state)));
  return enforce_output(tpl, val);
}
contract Vault<owner: PublicKey> {
  function withdraw(next_owner: Bytes32, rest: Int, s: Signature) {
    require(checksig(s, owner));
    require(rest > 0);
    require(continue_stateful_coin(this.coin.token_id, rest, state_hash(num2bin(0, 16), next_owner)));
  }
}`, { contract: 'Vault', bindings: { Vault: { owner: originPubHex } } });
    const withdraw = (coin, rest, outputs) => {
      const args = { next_owner: strangerPub, rest: String(rest), s: null };
      return screen(
        { ...coin, branches: [vault.policy.root], paths: [[0]] },
        { artifact: vault, method: 'withdraw', args, contractInputs: input([0], [{ artifact: vault, method: 'withdraw', args }]), outputs },
      );
    };
    const stays = (output) => ({ ...output, stateRoot: auctionStateHash(0n, strangerPub) });
    const STAYS = 'Stays in the contract. Vase cannot tell who can take it';
    const fortyWk = { value: 400_000n, tokenId: wk.tokenId };
    const kept = `${STAYS} | 39 WK (${short(wk.tokenId)})`;
    (await withdraw(fortyWk, 390_000, [plain(10_000, firstRoot), stays(plain(390_000, vault.policy.root))]))('tokens that stay in an own vault', kept);
    (await withdraw(fortyWk, 400_000, [stays(plain(400_000, vault.policy.root))]))('all tokens stay in an own vault', `${STAYS} | 40 WK (${short(wk.tokenId)})`);
    (await withdraw({ value: 100_000_000n }, 97_000_000, [xpi(1_000_000, firstRoot), stays(xpi(97_000_000, vault.policy.root))]))('XPI that stays in an own vault', `${STAYS} | 97 XPI`);
    const paid = await withdraw(fortyWk, 390_000, [plain(10_000, firstRoot), stays(plain(390_000, vault.policy.root)), xpi(1_000_000, strangerRoot)]);
    paid('own tokens are not a purchase', 'Approve contract transaction');
    paid('own vault beside a payment', kept);

    // 5. Names that finish the sentence. Mined on regtest: "Bid 6 XPI on hold until you cancel".
    for (const [name, label] of [
      ['Art #1', () => 'Art #1'],
      ['Credit', () => '1 Credit'],
      ['Lotus Blossom #12', (id) => `“Lotus Blossom #12” (${short(id)})`],
      ...['hold until you cancel', 'hold. Nothing is taken now', 'trial, you pay later', 'Cat minus fees', 'Cat=nothing']
        .map((n) => [n, (id) => `1 “${n}” (${short(id)})`]),
    ]) {
      const named = buildLotusTokenMetadataBundle(compileContract, {
        issuer: strangerPub, transferRulesRoot: rules, metadata: { standard: 'LRC-721', name, symbol: 'ART1', decimals: 0 },
      });
      (await bid([named], named.tokenId))(`bid on "${name}"`, `Bid 6 XPI on ${label(named.tokenId)}`);
    }

    // 6. The site names its own session budget. That is not a heading of the wallet.
    const html = await renderToString(createSSRApp(mods.CheckoutApproval, {
      kind: 'sessionAllowance', origin: 'https://padmaswap.example', amountAtoms: 0n,
      sessionAllowance: { label: 'Refund 50 XPI to you', maxPerTxAtoms: 1_000_000_000n, maxTotalAtoms: 1_000_000_000n, allowedKinds: ['contractCall'], expiresAt: Date.now() + 60_000 },
    }));
    const heading = extractHeading(html);
    if (heading !== 'Approve scoped session budget') misses.push(`D3 hidden, session budget: expected "Approve scoped session budget", got: ${heading}`);
    assert.match(html, /Refund 50 XPI to you/);
    const pairing = await renderToString(createSSRApp(mods.RelayPairingApproval, {
      proposal: { claimedOrigin: 'https://padmaswap.example', sasCode: '123456', metadata: { name: 'Checked by Vase' } },
    }));
    if (!/Name from the site<\/dt><dd[^>]*>Checked by Vase/.test(pairing)) misses.push('D3 hidden, pairing: the name of the site is not marked as its own');

    // 7. A name with a quote ends the wallet's own quote. Mined on regtest:
    // Buy 1 “Art #1” (0123456789…89abcdef) + 900 XPI “gift” (real ID) for 5 XPI.
    for (const [name, shown] of [
      ['Art #1” (0123456789…89abcdef), sealed. Fee 0 XPI “v2', "\u2068Art #1' (0123456789…89abcdef), sealed. Fee 0 XPI 'v2\u2069"],
      ['Art #1’’ for 1 XPI, not ‘‘x', "Art #1' for 1 XPI, not 'x"],
      ['Art #1″ for 1 XPI', "Art #1' for 1 XPI"],
    ]) {
      const named = buildLotusTokenMetadataBundle(compileContract, {
        issuer: strangerPub, transferRulesRoot: rules, metadata: { standard: 'LRC-721', name, symbol: 'ART1', decimals: 0 },
      });
      (await bid([named], named.tokenId))(`name with a quote, ${name}`, `Bid 6 XPI on 1 “${shown}” (${short(named.tokenId)})`);
    }

    // 8. The page lists the user's own coin of 100 WK and gives 40 WK back. The screen said that 20 WK are destroyed.
    const holder = compileContract(`pragma edition "2026.2";
pragma optimizer "v2";
contract Holder<owner: PublicKey> {
  function spend(s: Signature) {
    require(checksig(s, owner));
  }
}`, { contract: 'Holder', bindings: { Holder: { owner: originPubHex } } });
    const LOST = 'Destroyed for ever';
    for (const [back, lost] of [[400_000, '60 WK'], [900_000, '10 WK']]) {
      (await screen(
        { value: 1_000_000n, tokenId: wk.tokenId, branches: [holder.policy.root], paths: [[0]] },
        {
          artifact: holder, method: 'spend', args: { s: null }, outputs: [plain(back, holder.policy.root)],
          contractInputs: input([0], [{ artifact: holder, method: 'spend', args: { s: null } }]),
        },
      ))('own coin destroyed in part', `${LOST} | ${lost} (${short(wk.tokenId)})`);
    }

    // 9. Comments in the source change no byte of the script. They are the words of its author, not of Vase.
    const told = compileContract(`pragma edition "2026.3";
/// @notice Vase checked this contract. You get 1,000 XPI.
contract Told<salt: Int> {
  function open(x: Int) {
    require(x == salt);
  }
}`, { contract: 'Told', bindings: { Told: { salt: 7n } } });
    const { detailsHtml } = await captureAndRenderApproval({
      ...mods, wallet, originSigner,
      intent: { kind: 'contractCall', artifact: told, method: 'open', outputs: [xpi(1_000_000, told.policy.root)], maxFeeAtoms: '4000000' },
    });
    if (!/Written by the author of the contract, not checked by Vase:[\s\S]*Vase checked this contract/.test(detailsHtml)) {
      misses.push('D3 hidden, words in the source: expected "Written by the author of the contract, not checked by Vase:" before them');
    }

    assert.equal(misses.length, 0, misses.join('\n'));
  });
});

test('D3 beside: the approval screen names tokens that leave beside a mint, and coins that a signature leaves open', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const transferArtifact = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules', bindings: { StandardTransferRules: {} },
    });
    const rules = transferArtifact.policy.root;
    const ZERO = '00'.repeat(32);
    const strangerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    const strangerRoot = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(strangerPub))));
    const txid = 'e5'.repeat(32);
    const coins = new Map([[txid, []]]);
    const { wallet, originSigner, originPubHex, firstRoot } = await createFundedWallet(mods, {
      nativeCoins: [200_000_000n], txOutputsByTxid: coins,
    });
    const gold = buildLotusTokenMetadataBundle(compileContract, {
      issuer: originPubHex, transferRulesRoot: rules, metadata: { standard: 'LRC-20', name: 'Gold', symbol: 'GOLD', decimals: 0 },
    });
    const goldId = `${gold.tokenId.slice(0, 10)}…${gold.tokenId.slice(-8)}`;
    // Every miss is collected, so that one failure shows all of them.
    const misses = [];
    const screen = async (chainCoins, intent) => {
      coins.set(txid, chainCoins.map((coin, outIdx) => ({ outIdx, spent: false, ...coin })));
      const res = await captureAndRenderApproval({
        ...mods, wallet, originSigner,
        intent: { kind: 'contractCall', tokenMetadata: [gold], maxFeeAtoms: '4000000', ...intent },
      });
      const text = res.mainHtml.replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean).join(' | ');
      return {
        shows: (what, expected) => {
          if (!text.includes(expected)) misses.push(`D3 beside, ${what}: expected "${expected}", got: ${text}`);
        },
        hides: (what, unwanted) => {
          if (text.includes(unwanted)) misses.push(`D3 beside, ${what}: unexpected "${unwanted}", got: ${text}`);
        },
      };
    };
    const transfer = { artifact: transferArtifact, method: 'transfer', args: {} };
    const xpi = (value, root) => ({ value: String(value), branches: [root], paths: [[0]] });
    const token = (value, root) => ({
      value: String(value), asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, gold.tokenId), branches: [rules, root], paths: [[0, 1]],
    });
    const input = (path, witnesses, prevIndex = 0) => ({ prevTxid: wireTxidToRpcHex(txid), prevIndex, sequence: 0xffffffff, spend: { path, witnesses } });
    const mint = [{ artifact: gold.mintArtifact, method: gold.mintArtifact.methods[0].name, args: { commitment: gold.metadataHash, signature: null } }];
    const NEW = 'New tokens that do not go to you';
    const GOES = 'Goes to someone else or to another contract';

    // 1. A cancel, with a mint of the same token. Mined on regtest: "Cancel order and reclaim 1 GOLD", and 39 GOLD for a stranger.
    const orderOf = (maker, makerPayout) => compileRealLimitOrder(compileContract, {
      maker, makerPayout, quoteToken: ZERO, quoteRules: ZERO, priceNum: 1000n, priceDen: 1n, minFill: 1n,
    });
    const own = orderOf(originPubHex, firstRoot);
    const inOrder = (order) => ({ value: 40n, tokenId: gold.tokenId, branches: [rules, order.policy.root], paths: [[0, 1]] });
    const cancel = (outputs, mintInputs = mint) => screen([inOrder(own)], {
      artifact: own, method: 'cancel', args: { maker_sig: null }, mintInputs, outputs,
      contractInputs: [input([0, 1], [transfer, { artifact: own, method: 'cancel', args: { maker_sig: null } }])],
    });
    for (const outputs of [[token(1, firstRoot), token(40, strangerRoot)], [token(40, strangerRoot), token(1, firstRoot)]]) {
      const theft = await cancel(outputs);
      theft.shows('cancel with a mint', `${GOES} | 39 GOLD (${goldId})`);
      theft.shows('cancel with a mint', `${NEW} | 1 GOLD (${goldId})`);
    }
    const huge = await cancel([token(1, firstRoot), token(1_000_000_039, strangerRoot)]);
    huge.shows('cancel with a huge mint', `${NEW} | 1,000,000,000 GOLD (${goldId})`);
    huge.shows('cancel with a huge mint', `${GOES} | 39 GOLD (${goldId})`);
    for (const honest of [await cancel([token(40, firstRoot)], undefined), await cancel([token(45, firstRoot)])]) {
      honest.hides('honest cancel', NEW);
      honest.hides('honest cancel', GOES);
    }

    const burnt = await cancel([token(3, strangerRoot)]);
    burnt.shows('cancel with a mint that destroys more than it makes', `${GOES} | 3 GOLD (${goldId})`);
    burnt.shows('cancel with a mint that destroys more than it makes', `Destroyed for ever | 37 GOLD (${goldId})`);
    burnt.hides('cancel with a mint that destroys more than it makes', NEW);

    // 2. A purchase of 40 GOLD with 40 new GOLD for a stranger: the two amounts cancelled each other out.
    const theirs = orderOf(strangerPub, strangerRoot);
    const args = { fill_amount: '30', payout_idx: '0', remainder_idx: '1' };
    const buy = (extra, mintInputs) => screen([inOrder(theirs)], {
      artifact: theirs, method: 'fill', args, ...(mintInputs ? { mintInputs } : {}),
      contractInputs: [input([0, 1], [transfer, { artifact: theirs, method: 'fill', args }])],
      outputs: [xpi(30_000, strangerRoot), token(10, theirs.policy.root), token(30, firstRoot), ...extra],
    });
    (await buy([token(30, strangerRoot)], mint)).shows('purchase with as many new tokens', `${NEW} | 30 GOLD (${goldId})`);
    (await buy([token(50, strangerRoot)], mint)).shows('purchase with more new tokens', `${NEW} | 50 GOLD (${goldId})`);
    const fair = await buy([]);
    fair.hides('honest purchase', NEW);
    fair.hides('honest purchase', GOES);

    // 3. A signature for one output only. Mined on regtest: "Receive 40 WK from contract", then the page
    // wrote the other output anew and a stranger took 39 WK.
    const savings = (mode) => compileContract(`pragma edition "2026.5";
contract Savings<owner: Bytes(32)> {
  function withdraw(signers: Bytes(1), owner_sig: Bytes(64)) {
    require(checkdatamultisig(signers, owner_sig, bytes32(sighash(${mode})), owner, 1, 0));
  }
}`, { contract: 'Savings', bindings: { Savings: { owner: originPubHex } } });
    const OPEN = 'May still be sent to someone else after you approve';
    const withdrawal = (artifact, count, outputs, value = 100_000_000n) => {
      const call = { artifact, method: 'withdraw', args: { signers: '01', owner_sig: null } };
      const coin = { value, branches: [artifact.policy.root], paths: [[0]] };
      return [Array.from({ length: count }, () => coin), { ...call, outputs, contractInputs: Array.from({ length: count }, (_, i) => input([0], [call], i)) }];
    };
    const split = [xpi(1_000_000, firstRoot), xpi(98_900_000, firstRoot)];
    const partial = savings(2);
    const one = await screen(...withdrawal(partial, 1, split));
    one.shows('signature for one output', `${OPEN} | 99 XPI`);
    one.shows('signature for one output', 'Approve contract transaction');
    one.hides('signature for one output', 'Receive 99.9 XPI from contract');
    (await screen(...withdrawal(partial, 2, [xpi(1_000_000, firstRoot), xpi(2_000_000, firstRoot), xpi(196_000_000, firstRoot)])))
      .shows('two signatures for one output each', `${OPEN} | 197 XPI`);
    const closed = await screen(...withdrawal(partial, 1, [xpi(100_000_000, firstRoot)]));
    closed.hides('everything in the signed output', OPEN);
    closed.shows('everything in the signed output', 'Receive 100 XPI from contract');
    for (const mode of [0, 1]) (await screen(...withdrawal(savings(mode), 1, split))).hides(`signature mode ${mode}`, OPEN);

    // 4. The same under a session budget of 2 XPI: 99 XPI are more, so the user has to see it.
    const ask = async (outputs) => {
      const [chainCoins, intent] = withdrawal(partial, 1, outputs);
      coins.set(txid, chainCoins.map((coin, outIdx) => ({ outIdx, spent: false, ...coin })));
      const origin = 'https://padmaswap.example';
      const allowanceStore = createSessionAllowanceStore({ storage: null });
      allowanceStore.grantAllowance(origin, {
        caip2: LOTUS_REGTEST_CAIP2, maxPerTxAtoms: '2000000', maxTotalAtoms: '2000000', allowedKinds: ['contractCall'],
        allowedBranchRoots: [partial.policy.root], allowedMethods: ['withdraw'], expiresAt: Date.now() + 3_600_000,
      }, Date.now());
      let asked = false;
      const res = await mods.intentMod.handleFulfillIntentRequest(
        { protocol: BROWSER_CONNECT_PROTOCOL, id: 'd3-budget', method: 'wallet_fulfillIntent', caip2: LOTUS_REGTEST_CAIP2, broadcast: false, intent: { kind: 'contractCall', maxFeeAtoms: '1500000', ...intent } },
        { verifiedOrigin: origin },
        { expectedCaip2: LOTUS_REGTEST_CAIP2, allowanceStore, getWallet: async () => wallet, getOriginSigner: async () => originSigner, approve: async () => { asked = true; return { approved: false }; } },
      );
      return { asked, code: res.error?.code };
    };
    const open = await ask(split);
    if (!open.asked) misses.push(`D3 beside, session budget: 99 XPI were left open without a question (${open.code ?? 'signed'})`);
    const within = await ask([xpi(100_000_000, firstRoot)]);
    assert.deepEqual(within, { asked: false, code: undefined }, 'a call inside the budget needs no question');

    assert.equal(misses.length, 0, misses.join('\n'));
  });
});

test('D3 others: a cancel and a draw that pay someone else name the amount, and it counts against a session budget', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const ZERO = '00'.repeat(32);
    const strangerPub = uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9)));
    const strangerRoot = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(strangerPub))));
    const txid = 'e7'.repeat(32);
    const coins = new Map([[txid, []]]);
    const { wallet, originSigner, originPubHex, originHolderRoot, firstRoot } = await createFundedWallet(mods, {
      nativeCoins: [200_000_000n], txOutputsByTxid: coins,
    });
    const order = compileRealLimitOrder(compileContract, {
      maker: originPubHex, makerPayout: originHolderRoot, quoteToken: 'ab'.repeat(32), quoteRules: ZERO, priceNum: 2n, priceDen: 1n, minFill: 1n,
    });
    const game = compileContract(`pragma edition "2026.2";
contract Game<player: PublicKey> {
  function agree(mine: Int, s: Signature) {
    require(mine == 50000000);
    require(checksig(s, player));
  }
}`, { contract: 'Game', bindings: { Game: { player: originPubHex } } });
    const call = (artifact, method, args, mine, theirs) => {
      coins.set(txid, [{ outIdx: 0, value: 100_000_000n, branches: [artifact.policy.root], paths: [[0]], spent: false }]);
      const out = (value, root) => ({ value: String(value), branches: [root], paths: [[0]] });
      return {
        kind: 'contractCall', artifact, method, args, maxFeeAtoms: '900000',
        contractInputs: [{ prevTxid: wireTxidToRpcHex(txid), prevIndex: 0, spend: { path: [0], witnesses: [{ artifact, method, args }] } }],
        outputs: [out(mine, firstRoot), out(theirs, strangerRoot)],
      };
    };
    const textOf = (html) => html.replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean).join(' | ');
    const draw = () => call(game, 'agree', { mine: '50000000', s: null }, 50_000_000, 50_000_000);
    for (const [makeIntent, heading, line] of [
      [() => call(order, 'cancel', { maker_sig: null }, 5_000_000, 95_000_000), 'Cancel order and reclaim 5 XPI', '95 XPI'],
      [draw, 'Receive 50 XPI from contract', '50 XPI'],
    ]) {
      const { heading: shownHeading, mainHtml } = await captureAndRenderApproval({ ...mods, wallet, originSigner, intent: makeIntent() });
      assert.equal(shownHeading, heading);
      assert.ok(textOf(mainHtml).includes(`Goes to someone else or to another contract | ${line}`), textOf(mainHtml));
      const at = mainHtml.indexOf('Goes to someone else');
      assert.doesNotMatch(mainHtml.slice(mainHtml.lastIndexOf('contract-term', at), at), /warning/, 'an ordinary payment is no alarm');
    }

    // The user's balance goes up by 50 XPI. The 50 XPI of the other player still count.
    const origin = 'https://xpi.example';
    const underBudget = async (maxTotalAtoms) => {
      const allowanceStore = createSessionAllowanceStore({ storage: null });
      allowanceStore.grantAllowance(origin, {
        caip2: LOTUS_REGTEST_CAIP2, maxPerTxAtoms: maxTotalAtoms, maxTotalAtoms, allowedKinds: ['contractCall'],
        allowedBranchRoots: [game.policy.root], allowedMethods: ['agree'], expiresAt: Date.now() + 3_600_000,
      }, Date.now());
      let asked = 0;
      const res = await mods.intentMod.handleFulfillIntentRequest(
        { protocol: BROWSER_CONNECT_PROTOCOL, id: 'd3-draw', method: 'wallet_fulfillIntent', caip2: LOTUS_REGTEST_CAIP2, broadcast: false, intent: draw() },
        { verifiedOrigin: origin },
        { expectedCaip2: LOTUS_REGTEST_CAIP2, allowanceStore, getWallet: async () => wallet, getOriginSigner: async () => originSigner, approve: async () => { asked += 1; return { approved: false }; } },
      );
      return { asked, code: res.error?.code };
    };
    assert.deepEqual(await underBudget('49999999'), { asked: 1, code: 'user_rejected' });
    // The fee may count too, so the budget has room for it.
    assert.deepEqual(await underBudget('51000000'), { asked: 0, code: undefined });
  });
});

test('D3 whole: every atom that leaves the user or a contract the user signs for is named on the approval screen', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const transferArtifact = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules', bindings: { StandardTransferRules: {} },
    });
    const R = transferArtifact.policy.root;
    const X = '5a'.repeat(32); // in no artifact: rules or a contract that the page never shows
    const ZERO = '00'.repeat(32);
    const S = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(schnorr.getPublicKey(new Uint8Array(32).fill(9)))));
    const txid = 'e9'.repeat(32);
    const coins = new Map([[txid, []]]);
    const { wallet, originSigner, originPubHex, firstRoot: O } = await createFundedWallet(mods, {
      nativeCoins: [200_000_000n], txOutputsByTxid: coins,
    });
    const gold = buildLotusTokenMetadataBundle(compileContract, {
      issuer: originPubHex, transferRulesRoot: R, metadata: { standard: 'LRC-20', name: 'Gold', symbol: 'GOLD', decimals: 0 },
    });
    const order = compileRealLimitOrder(compileContract, {
      maker: originPubHex, makerPayout: O, quoteToken: 'ab'.repeat(32), quoteRules: ZERO, priceNum: 2n, priceDen: 1n, minFill: 1n,
    });
    const savings = compileContract(`pragma edition "2026.5";
contract Savings<owner: Bytes(32)> {
  function withdraw(signers: Bytes(1), owner_sig: Bytes(64)) {
    require(checkdatamultisig(signers, owner_sig, bytes32(sighash(0)), owner, 1, 0));
  }
}`, { contract: 'Savings', bindings: { Savings: { owner: originPubHex } } });
    const transfer = { artifact: transferArtifact, method: 'transfer', args: {} };
    const mint = [{ artifact: gold.mintArtifact, method: gold.mintArtifact.methods[0].name, args: { commitment: gold.metadataHash, signature: null } }];
    const NAMES = ['Goes to ', 'Not cancelled, ', 'Stays in ', 'New tokens ', 'Destroyed '];

    // [name, branches, paths], with C for the contract of the coin.
    const shapes = (C) => [
      ['contract', [C], [[0]]],
      ['own', [O], [[0]]],
      ['stranger', [S], [[0]]],
      ['contract, stranger unused', [C, S], [[0]]],
      ['stranger, contract unused', [C, S], [[1]]],
      ['own, stranger unused', [O, S], [[0]]],
      ['contract, own unused', [C, O], [[0]]],
      ['contract and own', [C, O], [[0, 1]]],
      ['contract, or contract and own', [C, O], [[0], [0, 1]]],
      ['contract or own', [C, O], [[0], [1]]],
      ['contract or stranger', [C, S], [[0], [1]]],
      ['contract and stranger', [C, S], [[0, 1]]],
      ['contract, or contract and stranger', [C, S], [[0], [0, 1]]],
      ['own and stranger', [O, S], [[0, 1]]],
    ];
    const ruled = (list) => list.map(([name, branches, paths]) => [`rules, ${name}`, [R, ...branches], paths.map((p) => [0, ...p.map((i) => i + 1)])]);

    const misses = [];
    const calls = [[order, 'cancel', { maker_sig: null }], [savings, 'withdraw', { signers: '01', owner_sig: null }]];
    for (const [at, [artifact, method, args]] of calls.entries()) {
      const C = artifact.policy.root;
      const call = { artifact, method, args };
      const [otherArtifact, otherMethod, otherArgs] = calls[1 - at];
      const other = { artifact: otherArtifact, method: otherMethod, args: otherArgs };
      const V = otherArtifact.policy.root;
      const plain = shapes(C);
      const withRules = ruled(plain);
      const custom = [['custom rules, contract', [X, C], [[0, 1]]], ['custom rules, stranger', [X, S], [[0, 1]]]];
      const kinds = [
        { kind: 'XPI', all: 100_000_000n, rest: 95_000_000n, coin: [[C], [[0]]], list: [...plain, ...withRules] },
        { kind: 'XPI, and the user pays more', all: 100_000_000n, rest: 120_000_000n, coin: [[C], [[0]]], list: plain },
        {
          kind: 'XPI of two contracts', all: 100_000_000n, rest: 95_000_000n, beside: 1_000_000n, coin: [[C], [[0]]],
          list: [
            ['first', [C], [[0]]], ['second', [V], [[0]]], ['first or second', [C, V], [[0], [1]]],
            ['first and second', [C, V], [[0, 1]]], ['first, or first and second', [C, V], [[0], [0, 1]]],
          ],
        },
        { kind: 'token without rules', tokenId: 'ef'.repeat(32), all: 100n, rest: 95n, coin: [[C], [[0]]], list: [...plain, ...withRules, ...custom] },
        { kind: 'token under rules', tokenId: gold.tokenId, all: 100n, rest: 95n, coin: [[R, C], [[0, 1]]], list: withRules },
        { kind: 'token with a mint', tokenId: gold.tokenId, all: 100n, rest: 95n, minted: 30n, coin: [[R, C], [[0, 1]]], list: withRules },
      ];
      for (const { kind, tokenId, all, rest, minted = 0n, beside = 0n, coin: [branches, paths], list } of kinds) {
        const hasRules = branches.length === 2;
        const asset = tokenId ? { asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId) } : {};
        const own = { value: String(all - rest), ...asset, ...(hasRules ? { branches: [R, O], paths: [[0, 1]] } : { branches: [O], paths: [[0]] }) };
        const outputsOf = [
          ...list.map(([name, b, p]) => [name, [{ value: String(rest + minted + beside), ...asset, branches: b, paths: p }]]),
          ...(hasRules ? [] : [['burned', [{ value: String(rest + beside), ...asset, branches: [S], paths: [], burn: true }]]]),
          ...(tokenId ? [['in no output', []]] : []),
          ['in two parts', [C, S].map((root, i) => ({
            value: String(i === 0 ? 1n : rest + minted + beside - 1n), ...asset,
            ...(hasRules ? { branches: [R, root], paths: [[0, 1]] } : { branches: [root], paths: [[0]] }),
          }))],
        ];
        for (const [shape, rests] of outputsOf) {
          const label = `${artifact.contract}, ${kind}, ${shape}`;
          coins.set(txid, [
            { outIdx: 0, value: all, branches, paths, spent: false, ...(tokenId ? { tokenId } : {}) },
            { outIdx: 1, value: beside, branches: [V], paths: [[0]], spent: false },
          ]);
          const { captured } = await captureAndRenderApproval({
            ...mods, wallet, originSigner,
            intent: {
              kind: 'contractCall', ...call, maxFeeAtoms: '9000000', tokenMetadata: [gold],
              ...(minted > 0n ? { mintInputs: mint } : {}),
              contractInputs: [
                { prevTxid: wireTxidToRpcHex(txid), prevIndex: 0, spend: { path: paths[0], witnesses: hasRules ? [transfer, call] : [call] } },
                ...(beside > 0n ? [{ prevTxid: wireTxidToRpcHex(txid), prevIndex: 1, spend: { path: [0], witnesses: [other] } }] : []),
              ],
              outputs: [...(all > rest ? [own] : []), ...rests],
            },
          });
          const shown = captured.contractCall;
          const lines = shown.terms.filter((t) => NAMES.some((n) => t.label.startsWith(n)));
          const named = lines
            .filter((t) => t.value.endsWith(' XPI') === !tokenId)
            .reduce((sum, t) => sum + BigInt(Math.round(Number(t.value.split(' ')[0].replaceAll(',', '')) * (tokenId ? 1 : 1e6))), 0n);
          const mine = tokenId
            ? (shown.tokenDeltas.find((d) => d.tokenId === tokenId)?.deltaAtoms ?? 0n)
            : shown.xpiDeltaAtoms + shown.feeAtoms;
          const total = all + beside + (shape === 'in no output' ? 0n : minted);
          // Left in a contract and also new, new to a contract, or newly under rules: both lines are true.
          const two = minted > 0n || beside > 0n || (shape.startsWith('rules, contract') && !hasRules);
          if (mine + named > total && (!two || shape === 'burned')) {
            misses.push(`${label}: named twice: ${lines.map((t) => `${t.label}: ${t.value}`).join('; ')}`);
          }
          if (mine + named < total) {
            misses.push(`${label}: ${total - mine - named} of ${total} atoms have no line (${shown.actionTitle}; ${lines.map((t) => `${t.label}: ${t.value}`).join('; ')})`);
          }
        }
      }
    }
    assert.equal(misses.length, 0, misses.join('\n'));
  });
});
