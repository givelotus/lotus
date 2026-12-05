import test from 'node:test';
import assert from 'node:assert/strict';
import {multiply,divide,parseDecimal,rational,decimalText} from '../dist/exact-decimal.js';

// Example of a strict *consumer* policy, not a neutral oracle setting.
// Never accept a real-money reference on the current testnet.
function acceptedPrice(env, expected, now) {
  const q=env?.data?.qualification, s=env?.snapshot, d=env?.data;
  if (env?.api_version!=='1'||d?.kind!=='energy_spend_reference'||
      q?.strict_eligible!==true||q.commercial_eligible!==true||q.network!=='mainnet'||
      q.chain!=='qualified'||q.assumptions!=='measured'||q.hardware_freshness!=='current'||q.electricity!=='current'||
      q.source_origin!=='persistent'||q.profile!==expected.profile||q.block_one!==expected.blockOne||
      s?.chain_id!==expected.chainId||s?.genesis!==expected.genesis||s?.profile_id!==expected.indexProfile||
      env.coverage?.complete!==true||!env.snapshot_token) throw new Error('Unqualified reference');
  const observed=Date.parse(d.observed_at);
  if(!Number.isFinite(observed)||observed>now||now-observed>60_000)throw new Error('Stale reference');
  const p=parseDecimal(d.usd_per_xpi);
  if(p.n===0n)throw new Error('Unavailable reference');
  return p;
}
test('strict consumer refuses even positive public testnet model prices',()=>{
  const fixture={api_version:'1',data:{kind:'energy_spend_reference',usd_per_xpi:'0.0000000000000315102383838383838383838',
    qualification:{strict_eligible:false,commercial_eligible:false,network:'testnet',chain:'qualified',assumptions:'model',electricity:'current'}}};
  assert.throws(()=>acceptedPrice(fixture,{},Date.now()),/Unqualified/);
});
test('external synthetic merchant acceptance, margin and supplier cost exact conversion',()=>{
  const cost=parseDecimal('1.08'), rate=parseDecimal('0.09'), reference=parseDecimal('0.18');
  assert.equal(decimalText(divide(cost,rate)),'12');
  assert.equal(decimalText(divide(cost,reference)),'6');
  const merchantQuote=divide(multiply(cost,parseDecimal('1.10')),multiply(reference,parseDecimal('0.90')));
  const atoms=multiply(merchantQuote,rational(1_000_000n));
  assert.equal((atoms.n+atoms.d-1n)/atoms.d,7_333_334n);
});
