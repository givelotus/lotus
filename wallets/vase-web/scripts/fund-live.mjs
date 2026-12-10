import { LOTUS_V2_REGTEST, decodeLotusV2Address } from '@givelotus/nakamoto/lotus-v2';
import { checkIdentity, rpc } from './lab-node.mjs';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

const address = process.argv[2];
const destination = address && decodeLotusV2Address(LOTUS_V2_REGTEST, address);
if (process.argv.length !== 3 || !destination?.ok || destination.value.type !== 1) {
  throw new Error('Pass the disposable rxpi receive address shown in the live Vase lab.');
}
await checkIdentity();
const result = await rpc('generatetoaddress', [profile.coinbase_maturity_blocks + 1, address]);
console.log(`Mined ${result.length} disposable blocks. Refresh the browser balance after Chronik catches up.`);
