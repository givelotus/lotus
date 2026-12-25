import test from 'node:test';
import assert from 'node:assert/strict';
import {decimalText, rational, parseDecimal} from '../dist/exact-decimal.js';
import {computeReference,computeEnergyPriceHistory,computeNetworkStatsHistory,
  selectScheduleEntry,computeNetworkStatsSnapshot,computeEnergyPriceSnapshot} from '../dist/oracle.js';
const start = Date.UTC(2026,8,1)/1000;
const next = start+86400;
const efficiencySchedule = [
  {effectiveUnix:start,effectiveDate:'2026-09-01',algorithm:'BLAKE3',hardwareProfile:'synthetic',efficiencyJPerGh:'2'},
  {effectiveUnix:next,effectiveDate:'2026-09-02',algorithm:'BLAKE3',hardwareProfile:'synthetic',efficiencyJPerGh:'3'},
];
const electricitySchedule = [
  {effectiveUnix:start,effectiveDate:'2026-09-01',usdPerKwh:'0.10',rateSource:'test fixture'},
  {effectiveUnix:next,effectiveDate:'2026-09-02',usdPerKwh:'0.20',rateSource:'test fixture'},
];
test('rational energy conversion uses per-block observations, not the latest rate',()=>{
  const r=computeReference([
    {time:start,work:3_600_000_000_000_000n,payoutAtoms:1_000_000n},
    {time:next,work:3_600_000_000_000_000n,payoutAtoms:1_000_000n},
  ],{efficiencySchedule,electricitySchedule});
  assert.equal(r.avu,'2.5');
  assert.equal(r.usd,'0.4');
  assert.equal(r.rates.length,2);
  assert.equal(r.contributions.length,2);
  assert.equal(r.contributions[0].expected_work,'3600000000000000');
  assert.equal(r.contributions[0].reward_atoms,'1000000');
});
test('future observation not retroactive, missing values not zero',()=>{
  assert.equal(selectScheduleEntry(efficiencySchedule,start-1),null);
  const r=computeReference([{time:start-1,work:1n,payoutAtoms:1n}],{efficiencySchedule,electricitySchedule});
  assert.equal(r.avu,null); assert.equal(r.usd,null);
  const p=computeReference([{time:start,work:1n,payoutAtoms:null}],{efficiencySchedule,electricitySchedule});
  assert.equal(p.avu,null);
});
test('arbitrary tiny positive amounts remain nonzero without exponent notation',()=>{
  assert.equal(decimalText(rational(1n,10n**55n)),'0.'+'0'.repeat(54)+'1');
  assert.equal(decimalText(parseDecimal('0.0952')),'0.0952');
  assert.equal(decimalText(rational(500n,11n)),'45.4545454545454545454545');
});
test('full history bucket not truncated at 720 blocks',()=>{
  const blocks=Array.from({length:721},(_,i)=>({height:BigInt(i+1),time:start+i,bits:0x1e7fffffn,totalSubsidyAtoms:null,
    minerRewardAtoms:i===0?null:1_000_000n,burnedAtoms:null,nonCoinbaseTxCount:0}));
  const items=computeEnergyPriceHistory(blocks,{interval:'1d',efficiencySchedule,electricitySchedule});
  assert.equal(items.length,1);
  assert.equal(items[0].from_height,'1'); assert.equal(items[0].through_height,'721');
  assert.equal(items[0].avu_per_xpi,null);
});
test('recent history cannot establish cumulative supply and omitted burn is unknown',()=>{
  const blocks=[{height:5n,time:start,bits:0x1e7fffffn,totalSubsidyAtoms:1n,minerRewardAtoms:1n}];
  const [bucket]=computeNetworkStatsHistory(blocks,{interval:'1d'});
  assert.equal(bucket.issuance_atoms,'1'); assert.equal(bucket.cumulative_issuance_atoms,null);
  assert.equal(bucket.burned_atoms,null); assert.equal(bucket.cumulative_burned_atoms,null);
  const stats=computeNetworkStatsSnapshot(blocks);
  assert.equal(stats.rewards.treasury_atoms,null); assert.equal(stats.rewards.burned_fees_atoms,null);
});
test('difficulty and expected work remain canonical decimal strings at target extremes',()=>{
  const high={height:1n,time:start,bits:0x01010000n,totalSubsidyAtoms:null,minerRewardAtoms:1n};
  const low={...high,bits:0x207fffffn};
  const hs=computeNetworkStatsSnapshot([high]);
  const ls=computeNetworkStatsSnapshot([low]);
  assert.match(hs.difficulty,/^[0-9]+(?:\.[0-9]+)?$/);
  assert.ok(Number(ls.difficulty)>0);
});

test('testnet genesis is excluded from exact work and reward inputs even in a two-block window',()=>{
  const block={height:1n,time:start,bits:0x1e7fffffn,totalSubsidyAtoms:null,minerRewardAtoms:null,coinbasePayoutAtoms:5000000000n};
  const genesis={...block,height:0n,bits:0x207fffffn,coinbasePayoutAtoms:null};
  const options={efficiencySchedule,electricitySchedule,rewardBasis:'native_coinbase_payout_share'};
  const withGenesis=computeEnergyPriceSnapshot([genesis,block],options);
  const without=computeEnergyPriceSnapshot([block],options);
  assert.equal(withGenesis.avu_per_xpi,without.avu_per_xpi);
  assert.equal(withGenesis.expected_hashes_per_block,without.expected_hashes_per_block);
  assert.equal(withGenesis.calculation_coverage.priced_blocks,'1');
  assert.equal(withGenesis.calculation_coverage.matching_reward_atoms,'2500000000');
  assert.deepEqual(withGenesis.calculation_inputs,without.calculation_inputs);
});
