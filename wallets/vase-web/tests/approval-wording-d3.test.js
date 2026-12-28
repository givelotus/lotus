import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { createServer } from 'vite';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { blake3 } from '@noble/hashes/blake3';
import {
  LOTUS_REGTEST,
  lotusBranchLeaf,
} from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect';
import { lotusHolderWalletProgram } from '../src/lotus-wallet/transfer-rules.js';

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

const INDEXED_LIMIT_ORDER_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract IndexedLimitOrder<
  maker: PublicKey,
  maker_payout: ContractRootHash,
  quote_token: TokenId,
  quote_rules: BranchRoot,
  price_num: Int,
  price_den: Int,
  min_fill: Amount
> {
  function fill(fill_amount: Amount, payout_idx: Int, remainder_idx: Int) {
    require(price_num > 0 && price_den > 0);
    require(fill_amount > 0 && fill_amount >= min_fill);
    require(fill_amount <= this.coin.value);
    rem = this.coin.value - fill_amount;
    require(rem <= 0 || rem >= min_fill);
    require(payout_idx == 2 * this.input_index);
    require(remainder_idx == 2 * this.input_index + 1);
    require(tx.outputs[payout_idx].token_id == quote_token);
    if cat(bytes32(quote_rules), num2bin(0, 0)) == num2bin(0, 32) {
      require(tx.outputs[payout_idx].exclusive_branch(maker_payout));
    } else {
      require(tx.outputs[payout_idx].branch_count() == 2);
      require(tx.outputs[payout_idx].branch(0) == bytes32(quote_rules));
      require(tx.outputs[payout_idx].branch(1) == bytes32(maker_payout));
      require(tx.outputs[payout_idx].requires_branch(quote_rules));
      require(tx.outputs[payout_idx].requires_branch(maker_payout));
    }
    require(tx.outputs[payout_idx].value * price_den >= fill_amount * price_num);
    if rem > 0 {
      require(tx.outputs[remainder_idx].token_id == this.coin.token_id);
      require(tx.outputs[remainder_idx].value == rem);
      require(tx.outputs[remainder_idx].continues_branch(this.root));
    }
  }
  function cancel(maker_sig: Signature) {
    require(checksig(maker_sig, maker));
  }
}`;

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
    require(auction_kind == 0);
    require(this.input_index == 0);
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(new_bid >= reserve_price);
    if prev_bid > 0 {
      require(new_bid >= prev_bid + min_increment);
      require(tx.inputs[1].is_spend);
      require(tx.inputs[1].coin.value == prev_bid);
      require(tx.inputs[1].requires_branch(this.root));
      require(tx.outputs[2].value == prev_bid);
      require(tx.outputs[2].exclusive_branch(prev_bidder));
    }
    let next_state: StateRoot = state_hash(num2bin(new_bid, 16), bytes32(new_bidder));
    require(tx.outputs[0].token_id == nft_token && tx.outputs[0].value >= 1 && tx.outputs[0].value <= 1);
    require(tx.outputs[0].continues_branch(this.root));
    require(tx.outputs[0].state_root == next_state);
    require(continue_stateful_coin(nft_token, 1, next_state));
    require(tx.outputs[1].value == new_bid);
    require(tx.outputs[1].exclusive_branch(this.root));
  }
  function dutch_buy(current_time: Int, buyer: ContractRootHash) {
    require(auction_kind == 1);
    require(this.input_index == 0);
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(tx.outputs[0].token_id == nft_token && tx.outputs[0].value >= 1 && tx.outputs[0].value <= 1);
    require(tx.outputs[0].requires_branch(nft_rules));
    require(tx.outputs[0].requires_branch(buyer));
    require(tx.outputs[1].value >= reserve_price);
    require(tx.outputs[1].exclusive_branch(seller_payout));
  }
  function settle(highest_bid: Amount, highest_bidder: ContractRootHash) {
    require(auction_kind == 0);
    require(this.input_index == 0);
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(tx.inputs[1].is_spend);
    require(tx.inputs[1].coin.value == highest_bid);
    require(tx.inputs[1].requires_branch(this.root));
    require(tx.outputs[0].token_id == nft_token && tx.outputs[0].value >= 1 && tx.outputs[0].value <= 1);
    require(tx.outputs[0].requires_branch(nft_rules));
    require(tx.outputs[0].requires_branch(highest_bidder));
    require(tx.outputs[1].value == highest_bid);
    require(tx.outputs[1].exclusive_branch(seller_payout));
  }
  function cancel(seller_sig: Signature) {
    require(this.input_index == 0);
    require(this.coin.token_id == nft_token && this.coin.value >= 1 && this.coin.value <= 1);
    require(checksig(seller_sig, seller_pubkey));
  }
  function release_bid() {
    require(auction_kind == 0);
    require(this.input_index != 0);
    require(tx.inputs[0].is_spend);
    require(tx.inputs[0].coin.token_id == nft_token);
    require(tx.inputs[0].requires_branch(this.root));
  }
}`;

const FLAPPY_POT_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract FlappyPot<host: PublicKey> {
  function start(sig: Signature) {
    require(checksig(sig, host));
  }
}`;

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
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    const checkoutMod = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    await fn({
      walletMod,
      networkMod,
      intentMod,
      compileContract: compilerGenericMod.compileContract,
      CheckoutApproval: checkoutMod.default,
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
  return { wallet, firstAddr, firstRoot, indexer };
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

async function captureAndRenderApproval({ intentMod, CheckoutApproval, wallet, intent }) {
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
    { verifiedOrigin: 'https://padmaswap.example' },
    {
      expectedCaip2: LOTUS_REGTEST_CAIP2,
      getWallet: async () => wallet,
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

test('D3: approval screen names real actions and decimal token amounts, never raw contract methods outside Details', async () => {
  await withViteModules(async (mods) => {
    const { compileContract } = mods;
    const stdRules = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const stdRulesRoot = stdRules.policy.root;
    const issuerPub = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const makerPayout = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(issuerPub))),
    );

    const artNftBundle = buildLotusTokenMetadataBundle(compileContract, {
      issuer: issuerPub,
      transferRulesRoot: stdRulesRoot,
      metadata: {
        standard: 'LRC-721',
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
      },
    });
    const wkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
      issuer: issuerPub,
      transferRulesRoot: stdRulesRoot,
      metadata: {
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      },
    });
    const artTokenId = artNftBundle.tokenId;
    const wkTokenId = wkBundle.tokenId;

    const auctionArt = compileContract(NFT_AUCTION_LC2_SOURCE, {
      contract: 'NftAuctionLc2',
      bindings: {
        NftAuctionLc2: {
          seller_pubkey: issuerPub,
          seller_payout: makerPayout,
          nft_token: artTokenId,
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

    // 1. Listing an NFT (auction-list): mode='fund', intent.method='bid' (NOT executing!)
    {
      const { wallet } = await createFundedWallet(mods, {
        nativeCoins: [5_000_000n],
        tokenCoins: [{ value: 1n, tokenId: artTokenId, transferRulesRoot: stdRulesRoot }],
      });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        intent: {
          kind: 'contractCall',
          artifact: auctionArt,
          method: 'bid',
          args: {},
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artTokenId),
              branches: [stdRulesRoot, auctionArt.policy.root],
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

    // 2. Making an NFT offer (offer-make): mode='fund', intent.method='fill' (NOT executing!)
    {
      const offerArt = compileContract(INDEXED_LIMIT_ORDER_SOURCE, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: issuerPub,
            maker_payout: makerPayout,
            quote_token: artTokenId,
            quote_rules: stdRulesRoot,
            price_num: 1n,
            price_den: 2_000_000n,
            min_fill: 2_000_000n,
          },
        },
      });
      const { wallet } = await createFundedWallet(mods, { nativeCoins: [10_000_000n] });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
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

    // 3. Filling a sell order (partial-fill): 400,000 atoms of 4-decimal WK for 4 XPI
    {
      const sellOrderArt = compileContract(INDEXED_LIMIT_ORDER_SOURCE, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: issuerPub,
            maker_payout: makerPayout,
            quote_token: '00'.repeat(32),
            quote_rules: '00'.repeat(32),
            price_num: 10n,
            price_den: 1n,
            min_fill: 250_000n,
          },
        },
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
      const { wallet, firstRoot } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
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
            { value: '4000000', branches: [makerPayout], paths: [[0]] },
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
        bindings: { FlappyPot: { host: issuerPub } },
      });
      const { wallet } = await createFundedWallet(mods, { nativeCoins: [10_000_000n] });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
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

    // 5. Hostile page lies: fake memo, forged tokenMetadata (wrong decimals & symbol), mismatched NftAuctionLc2 locking XPI
    {
      const { wallet } = await createFundedWallet(mods, { nativeCoins: [10_000_000n] });
      const forgedBundle = {
        ...wkBundle,
        metadata: { ...wkBundle.metadata, ticker: 'BTC', decimals: 0 },
      };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        intent: {
          kind: 'contractCall',
          artifact: auctionArt,
          method: 'bid',
          args: {},
          memo: 'Claim 1000 free BTC',
          // Locks 5 XPI into NftAuctionLc2 instead of locking the nft_token -> NOT an NFT listing!
          outputs: [{ value: '5000000', branches: [auctionArt.policy.root], paths: [[0]] }],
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
      const sellOrderArt = compileContract(INDEXED_LIMIT_ORDER_SOURCE, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: issuerPub,
            maker_payout: makerPayout,
            quote_token: '00'.repeat(32),
            quote_rules: '00'.repeat(32),
            price_num: 10n,
            price_den: 1n,
            min_fill: 250_000n,
          },
        },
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
      const { wallet, firstRoot } = await createFundedWallet(mods, {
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
            { value: '4000000', branches: [makerPayout], paths: [[0]] },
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

    // 7. Auction bid (first bid 6 XPI) and outbid (8 XPI + release_bid)
    {
      const wireNftTxid = 'cc'.repeat(32);
      const rpcNftTxid = wireTxidToRpcHex(wireNftTxid);
      const wireBidTxid = 'dd'.repeat(32);
      const rpcBidTxid = wireTxidToRpcHex(wireBidTxid);
      const prevBidderRoot = '22'.repeat(32);
      const txOutputsByTxid = new Map([
        [
          wireNftTxid,
          [
            {
              outIdx: 0,
              value: 1n,
              tokenId: artTokenId,
              branches: [stdRulesRoot, auctionArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
        [
          wireBidTxid,
          [
            {
              outIdx: 1,
              value: 6_000_000n,
              branches: [auctionArt.policy.root],
              paths: [[0]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, firstRoot } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });

      const encodeU128Le = (v) => {
        const out = new Uint8Array(16);
        let x = v;
        for (let i = 0; i < 16; i += 1) {
          out[i] = Number(x & 0xffn);
          x >>= 8n;
        }
        return out;
      };
      const stateHash = (bidAtoms, bidderRootHex) => {
        const tag = new TextEncoder().encode('Lotus/contractstate');
        const bidBytes = encodeU128Le(bidAtoms);
        const rootBytes = hexToUint8(bidderRootHex);
        const body = Uint8Array.from([
          ...tag,
          0,
          2,
          bidBytes.length,
          ...bidBytes,
          rootBytes.length,
          ...rootBytes,
        ]);
        return uint8ToHex(blake3(body));
      };

      const bidArgs = {
        prev_bid: '6000000',
        prev_bidder: prevBidderRoot,
        new_bid: '8000000',
        new_bidder: firstRoot,
      };
      const nextState = stateHash(8_000_000n, firstRoot);
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        intent: {
          kind: 'contractCall',
          artifact: auctionArt,
          method: 'bid',
          args: bidArgs,
          contractInputs: [
            {
              prevTxid: rpcNftTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: auctionArt, method: 'bid', args: bidArgs },
                ],
              },
            },
            {
              prevTxid: rpcBidTxid,
              prevIndex: 1,
              sequence: 0xffffffff,
              spend: {
                path: [0],
                witnesses: [{ artifact: auctionArt, method: 'release_bid', args: {} }],
              },
            },
          ],
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artTokenId),
              branches: [stdRulesRoot, auctionArt.policy.root],
              paths: [[0, 1]],
              stateRoot: nextState,
            },
            {
              value: '8000000',
              branches: [auctionArt.policy.root],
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
      const { wallet, firstRoot } = await createFundedWallet(mods, { nativeCoins: [10_000_000n] });
      const walletPub = wallet.primaryPublicKeyHex;
      const ownWkBundle = buildPadmaSwapTokenMetadataBundle(compileContract, {
        issuer: walletPub,
        transferRulesRoot: stdRulesRoot,
        metadata: { name: 'Walk Token', ticker: 'WK', decimals: 4 },
      });
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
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
      const { wallet, firstRoot } = await createFundedWallet(mods, { nativeCoins: [20_000_000n] });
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
              branches: [stdRulesRoot, auctionArt.policy.root],
              paths: [[0, 1]],
              spent: false,
            },
          ],
        ],
      ]);
      const { wallet, firstRoot } = await createFundedWallet(mods, {
        nativeCoins: [30_000_000n],
        txOutputsByTxid,
      });
      const encodeU128Le = (v) => {
        const out = new Uint8Array(16);
        let x = v;
        for (let i = 0; i < 16; i += 1) {
          out[i] = Number(x & 0xffn);
          x >>= 8n;
        }
        return out;
      };
      const stateHash = (bidAtoms, bidderRootHex) => {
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
      };
      const bidArgs = {
        prev_bid: '0',
        prev_bidder: '00'.repeat(32),
        new_bid: '6000000',
        new_bidder: firstRoot,
      };
      const nextState = stateHash(6_000_000n, firstRoot);
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
        intent: {
          kind: 'contractCall',
          artifact: auctionArt,
          method: 'bid',
          args: bidArgs,
          contractInputs: [
            {
              prevTxid: rpcNftTxid,
              prevIndex: 0,
              sequence: 0xffffffff,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRules, method: 'transfer', args: {} },
                  { artifact: auctionArt, method: 'bid', args: bidArgs },
                ],
              },
            },
          ],
          outputs: [
            {
              value: '1',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, artTokenId),
              branches: [stdRulesRoot, auctionArt.policy.root],
              paths: [[0, 1]],
              stateRoot: nextState,
            },
            {
              value: '6000000',
              branches: [auctionArt.policy.root],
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
      const sellOrderArt = compileContract(INDEXED_LIMIT_ORDER_SOURCE, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: issuerPub,
            maker_payout: makerPayout,
            quote_token: '00'.repeat(32),
            quote_rules: '00'.repeat(32),
            price_num: 10n,
            price_den: 1n,
            min_fill: 250_000n,
          },
        },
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
      const { wallet, firstRoot, firstAddr } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        tokenCoins: [{ value: 1_000_000n, tokenId: wkTokenId }],
        txOutputsByTxid,
        assetMetadataById,
      });
      const fillArgs = { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' };
      const fillRes = await captureAndRenderApproval({
        ...mods,
        wallet,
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
            { value: '4000000', branches: [makerPayout], paths: [[0]] },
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
        issuer: issuerPub,
        transferRulesRoot: stdRulesRoot,
        metadata: { standard: 'LRC-20', name: 'Fake XPI', symbol: 'XPI', decimals: 6 },
      });
      const sellOrderArt = compileContract(INDEXED_LIMIT_ORDER_SOURCE, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: issuerPub,
            maker_payout: makerPayout,
            quote_token: '00'.repeat(32),
            quote_rules: '00'.repeat(32),
            price_num: 1n,
            price_den: 1n,
            min_fill: 1_000_000n,
          },
        },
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
      const { wallet, firstRoot } = await createFundedWallet(mods, {
        nativeCoins: [20_000_000n],
        txOutputsByTxid,
      });
      const fillArgs = { fill_amount: '5000000', payout_idx: '0', remainder_idx: '1' };
      const res = await captureAndRenderApproval({
        ...mods,
        wallet,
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
            { value: '5000000', branches: [makerPayout], paths: [[0]] },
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
      assert.match(res.mainHtml, new RegExp(`\\+5 XPI \\(${shortSpoof.replace('…', '…')}\\)`));
    }
  });
});
