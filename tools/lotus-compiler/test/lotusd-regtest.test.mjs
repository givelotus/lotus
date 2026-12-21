import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import { instantiateContractArtifact } from '../dist/template.js';
import {
  contractSpendIntent,
  encodeAssetOutput,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../dist/transaction-runtime.js';
import {
  coinbaseMaturity, identifyRegtestRpc, openRegtestChain, skipWithoutNode, withRegtest,
} from './lotusd-regtest-harness.mjs';

const scalar = unhex('00'.repeat(31) + '01'); // Public test vector, regtest only.
const key = hex(schnorr.getPublicKey(scalar));
const giftTemplate = JSON.parse(readFileSync(new URL('../fixtures/gift-claim-template.json', import.meta.url), 'utf8'));

test('compiler regtest accepts both RPC hash orders for a matching native index', () => {
  const genesis = '12'.repeat(31) + '34';
  const reversed = '34' + '12'.repeat(31);
  const chainId = '56'.repeat(32);
  const chain = { kind: 'lotus', network: 'regtest', chainid: chainId, genesis };
  const binding = { genesis, chainId };
  assert.deepEqual(identifyRegtestRpc(chain, genesis, binding), {
    coreHashOrder: 'native', vmMethod: 'testvmtransaction',
  });
  assert.deepEqual(identifyRegtestRpc({ ...chain, genesis: reversed }, reversed, binding), {
    coreHashOrder: 'reverse-native', vmMethod: 'testvmtransaction',
  });
  const differentGenesis = '78'.repeat(32);
  assert.throws(() => identifyRegtestRpc(chain, differentGenesis, binding), /chain configuration/);
  assert.throws(() => identifyRegtestRpc(chain, genesis, { ...binding, chainId: differentGenesis }), /signing identity/);
  assert.throws(() => identifyRegtestRpc(chain, genesis, { ...binding, genesis: '78'.repeat(31) + '9a' }), /genesis disagree/);
});

test('compiler transactions pass the real node script and fee checks and mine a token mint',
  { skip: skipWithoutNode, timeout: 120_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    // The optional node test uses the same wire codecs as the clients.
    const { sdk, chain, chronik, quotedIntent: quote, policy, mine: mineTo } = await openRegtestChain(rpc, chronikUrl);
    const payment = compileContract(
      'contract Payment<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
      { contract: 'Payment', bindings: { Payment: { owner: key } } },
    );
    const native = value => ({ flags: 0, value, branches: [payment.policy.root], paths: [[0]] });
    const address = sdk.encodeLotusAddress(chain, 0, unhex(payment.policy.root));
    const decoded = await rpc('validateaddress', address);
    assert.equal(decoded.isvalid, true);
    assert.equal(decoded.scriptPubKey, hex(encodeAssetOutput(native(0n))));
    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [blockHex, block] = await Promise.all([
      rpc('getblock', firstBlock, 0), rpc('getblock', firstBlock),
    ]);
    const blockBytes = unhex(blockHex);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, blockBytes).transactions;
    const value = coinbase.outputs[0].value;
    const { txid: coinbaseId } = sdk.lotusTransactionIdentities(chain, coinbase);
    assert.equal(chronik.coreHashFromDigest(hex(coinbaseId)), block.tx[0], 'Coinbase ID disagrees with the node');
    const spend = (prevTxid, prevIndex, coin) => ({
      kind: 'spend', prevTxid, prevIndex, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0,
      witnesses: [{ artifact: payment, methodName: 'spend', args: { signature: null } }],
    });
    const sign = plan => finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(request => [
      request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32)),
    ])));
    const quotedIntent = () => quote(payment.target);
    const mine = final => mineTo(final, address);

    const common = await quotedIntent();
    const input = spend(hex(coinbaseId), 0, native(value));
    const plan = prepareTransactionCall({ ...common, inputs: [input], outputs: [], change: { output: native(0n) } });
    const underpriced = prepareTransactionCall({
      ...common,
      inputs: [input],
      outputs: [],
      change: { output: native(0n) },
      fee: { parameters: { ...common.fee.parameters, relayAtomsPerKcu: 1n, floorAtomsPerKcu: 1n } },
    });
    assert.ok(underpriced.feeAtoms < plan.feeAtoms);
    const rejected = await policy(sign(underpriced));
    assert.equal(rejected.allowed, false, JSON.stringify(rejected));
    assert.match(rejected['reject-reason'], /fee/i);

    const paymentTx = sign(plan);
    await mine(paymentTx);

    const mint = compileContract(
      'token TestToken<issuer: PublicKey> { function issue(amount: Amount, signature: Signature) { require(amount > 0); require(checksig(signature, issuer)); } }',
      { contract: 'TestToken', bindings: { TestToken: { issuer: key } } },
    );
    const mintPlan = prepareTransactionCall({
      ...await quotedIntent(),
      inputs: [spend(paymentTx.txid, 0, plan.intent.outputs[0]), { kind: 'mint', artifact: mint, methodName: 'issue', args: { signature: null } }],
      outputs: [{ ...native(1_000n), flags: 1, tokenId: mint.policy.root }],
      change: { output: native(0n) },
    });
    const minted = sign(mintPlan);
    await mine(minted);
    const { output: coin } = await chronik.output(minted.txid, 0);
    assert.equal(coin?.tokenId, mint.policy.root);
    assert.equal(coin?.value, 1_000n);

    // The wallet's GiftClaim template: fund two gifts, claim one, refund the other once its height is reached.
    const refundHeight = BigInt(await rpc('getblockcount')) + 10n;
    const gift = instantiateContractArtifact(giftTemplate, { claim_key: key, refund_key: key, refund_height: refundHeight });
    const giftCoin = value => ({ flags: 0, value, branches: [...gift.policy.branches], paths: gift.policy.paths.map(p => [...p]) });
    const changeIndex = mintPlan.intent.outputs.length - 1;
    const funded = sign(prepareTransactionCall({
      ...await quotedIntent(),
      inputs: [spend(minted.txid, changeIndex, mintPlan.intent.outputs[changeIndex])],
      outputs: [giftCoin(1_000_000n), giftCoin(1_000_000n)],
      change: { output: native(0n) },
    }));
    await mine(funded);
    const sweep = async (methodName, prevIndex, lock) => {
      const intent = contractSpendIntent(gift, methodName, {
        ...await quotedIntent(),
        prevTxid: funded.txid, prevIndex, sequence: 0xffffffff, coin: giftCoin(1_000_000n),
        ...(lock === undefined ? {} : { lock }),
        outputs: [native(1_000_000n - 20_000n)],
      }, { signature: 'FULL' });
      return sign(prepareTransactionCall(intent));
    };
    await mine(await sweep('claim', 0));
    const early = await policy(await sweep('refund', 1, (refundHeight << 8n) | 1n));
    assert.equal(early.allowed, false, JSON.stringify(early));
    await rpc('generatetoaddress', Number(refundHeight - BigInt(await rpc('getblockcount'))) - 1, address);
    await mine(await sweep('refund', 1, (refundHeight << 8n) | 1n));
  }),
);
