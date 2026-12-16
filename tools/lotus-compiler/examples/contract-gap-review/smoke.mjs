import { compileContract } from '../../dist/generic.js';
import { readFileSync } from 'node:fs';
const a = compileContract(readFileSync(new URL('./contracts/htlc.lotus', import.meta.url), 'utf8'), {contract:'Htlc', bindings:{Htlc:{receiver:'79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', sender:'79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', hashlock:'00'.repeat(32), refund_height: 10n}}});
console.log(Object.keys(a)); console.log(JSON.stringify(a.methods?.[0] ?? a.contracts, (k,v)=>typeof v==='bigint'?v.toString():v).slice(0,1500));
