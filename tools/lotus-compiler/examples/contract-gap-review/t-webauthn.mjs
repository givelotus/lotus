// Passkey wallet: a real P-256 WebAuthn assertion over base64url(sighash(0)).
import { sha256 } from '@noble/hashes/sha256';
import { p256 } from '@noble/curves/p256';
import { prepareTransactionCall, finalizeTransactionCall } from '../../dist/transaction-runtime.js';
import { MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex, record, saveResults, spendInput } from './lib.mjs';

const te = new TextEncoder();
const alice = TestWallet.fromSeed('alice');
const chain = new MockChain({ height: 100 });
chain.fund(alice, 10_000_000n);
const priv = p256.utils.randomPrivateKey();
const pk = p256.getPublicKey(priv, true);
const head = te.encode('{"type":"webauthn.get","challenge":"');
const tail = te.encode('","origin":"https://lotus.net"');
const art = compile('webauthn.lotus', 'PasskeyWallet', {
  pk: hex(pk), rp_hash: hex(sha256(te.encode('lotus.net'))), head: hex(head), tail: hex(tail),
  alpha: hex(te.encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_')),
});
const coin = fundContract(chain, alice, contractOutput(art, 1_000_000n));
const authData = new Uint8Array([...sha256(te.encode('lotus.net')), 0x05, 0, 0, 0, 7]);
const b64url = (b) => Buffer.from(b).toString('base64url');

function attempt(tamper) {
  const cdjFor = (challenge) => te.encode(`{"type":"webauthn.get","challenge":"${challenge}","origin":"https://lotus.net","crossOrigin":false}`);
  const build = (cdj, sig) => ({
    profile: 'P01-P02-P03-candidate-2026-10-14', chainId: chain.chainId, fee: { parameters: chain.feeParameters },
    inputs: [spendInput(coin, art, 'spend', { auth_data: authData, cdj, sig, nonce: null })],
    outputs: [alice.output(900_000n)],
  });
  // Witness arguments are outside the signing message, so a placeholder of the
  // same length gives the same sighash.
  const plan0 = prepareTransactionCall(build(cdjFor('A'.repeat(43)), new Uint8Array(64)));
  const digest = Buffer.from(plan0.requests.find((r) => r.argument === 'nonce').digest, 'hex');
  const cdj = cdjFor(tamper === 'challenge' ? b64url(sha256(digest)) : b64url(digest));
  const signed = sha256(new Uint8Array([...authData, ...sha256(cdj)]));
  const sig = p256.sign(signed, priv, { lowS: true, prehash: false }).toCompactRawBytes();
  const plan = prepareTransactionCall(build(cdj, tamper === 'sig' ? sig.map((x, i) => (i === 63 ? x ^ 1 : x)) : sig));
  const sigs = { [plan.requests[0].key]: alice.signDigest(plan.requests[0].digest) };
  return chain.submit(finalizeTransactionCall(plan, sigs), { artifacts: [art] });
}
const snap = chain.snapshot();
const ok = attempt();
chain.restore(snap);
const wrongChallenge = attempt('challenge');
chain.restore(snap);
const badSig = attempt('sig');
record({ name: 'Passkey (WebAuthn P-256 assertion, base64url challenge, JSON prefix)', pass: ok.ok, reject: !wrongChallenge.ok && !badSig.ok,
  budget: budget(art, 1, 1), passCu: ok.ok ? ok.totalCostCu : undefined,
  note: ok.ok ? `rejects: ${wrongChallenge.reason.slice(0, 50)} / ${badSig.reason.slice(0, 50)}` : ok.reason });
saveResults('results-webauthn.json');
