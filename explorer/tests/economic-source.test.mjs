import test from 'node:test';
import assert from 'node:assert/strict';
import {bundledDatasets,datasets,schedules,qualify} from '../economic-data.mjs';
import {computeEnergyPriceSnapshot} from '../dist/oracle.js';
import {validateRoute} from '../dist/client.js';

const now=Date.parse('2026-12-05T20:00:00Z');
const healthy={status:'current',fresh:true,failures:'0'};
const measuredHealth={status:'curated',fresh:true,failures:'0'};
const baseline=await bundledDatasets();
const rate=baseline.electricity.at(-1);
const scenario=baseline.efficiency[0];
const testBlock={height:1n,time:now/1000,bits:0x1e7fffffn,totalSubsidyAtoms:null,minerRewardAtoms:null,coinbasePayoutAtoms:5_000_000_000n};
function source(records,health){return {revision:'1',observations:records,health};}

test('bundled baseline contains qualified EIA record and explicitly modeled ratio',()=>{
  assert.equal(rate.value,'0.0952');
  assert.equal(rate.original_value,'9.52');
  assert.equal(rate.effective_from,'2026-09-01');
  assert.equal(scenario.status,'scenario');
  assert.equal(scenario.numerator,'500');
  assert.equal(scenario.denominator,'11');
  const price=computeEnergyPriceSnapshot([testBlock],{...schedules(baseline),rewardBasis:'native_coinbase_payout_share'});
  assert.equal(price.usd_per_xpi,'0.0000000000000630204767676767676767677');
  assert.equal(qualify(price,true,baseline,now).hardware_freshness,'model');
  assert.equal(qualify(price,true,baseline,now).commercial_eligible,false);
});
test('accepts valid max hardware text and provenance, rejects incompatible shape and ratio',()=>{
  const measurement={...scenario,id:'e'.repeat(64),kind:'measured',status:'measured',
    hardware:'M'.repeat(200),trial_count:'11000000000',elapsed_seconds:'100',energy_joules:'500',power_boundary:'whole_device_wall',software_revision:'a'.repeat(40),source_url:'https://example.invalid/'+'m'.repeat(1800),methodology:'Synthetic whole-device fixture; not a published observation.'};
  const d=datasets(source([rate],healthy),source([measurement],measuredHealth));
  const price=computeEnergyPriceSnapshot([testBlock],{...schedules(d),rewardBasis:'native_coinbase_payout_share'});
  assert.doesNotThrow(()=>validateRoute('/price',price));
  assert.equal(qualify(price,true,d,now).hardware_freshness,'current');
  const badHealth={...healthy,failures:0};
  assert.throws(()=>datasets(source([rate],badHealth),source([measurement],measuredHealth)),/health/);
  assert.throws(()=>datasets(source([{...rate,region:'wrong'}],healthy),source([measurement],measuredHealth)),/electricity series/);
  assert.throws(()=>datasets(source([{...rate,value:'9.52'}],healthy),source([measurement],measuredHealth)),/normalization mismatch/);
  assert.throws(()=>datasets(source([{...rate,effective_to:'2026-10-02'}],healthy),source([measurement],measuredHealth)),/normalization mismatch/);
  assert.throws(()=>datasets(source([rate],healthy),source([{...measurement,numerator:'999'}],measuredHealth)),/ratio differs/);
  assert.throws(()=>datasets(source([rate],healthy),source([{...measurement,trial_count:'100'}],measuredHealth)),/whole-device evidence/);
  assert.throws(()=>datasets(source([rate],healthy),source([{...measurement,power_boundary:null}],measuredHealth)),/evidence incomplete/);
  const stale=datasets(source([rate],healthy),source([measurement],{...measuredHealth,fresh:false}));
  assert.equal(qualify(price,true,stale,now).hardware_freshness,'stale');
  assert.equal(qualify(price,true,stale,now).reference_eligible,false);
});

test('fresh electricity remains current when reward denominator is unknown',()=>{
  const d=datasets(source([rate],healthy),source([scenario],{status:'baseline',fresh:false,failures:'0'}));
  const price=computeEnergyPriceSnapshot([{...testBlock,coinbasePayoutAtoms:null}],{...schedules(d),rewardBasis:'native_coinbase_payout_share'});
  assert.equal(price.usd_per_xpi,null);
  assert.equal(price.calculation_coverage.complete_assumptions,true);
  assert.equal(price.calculation_coverage.payout_known_blocks,'0');
  const qualification=qualify(price,true,d,now);
  assert.equal(qualification.electricity,'current');
  assert.equal(qualification.hardware_freshness,'model');
  assert.equal(qualification.reference_eligible,false);
});
