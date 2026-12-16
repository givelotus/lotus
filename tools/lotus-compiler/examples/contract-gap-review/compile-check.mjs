import { compile, budget } from './lib.mjs';
const K = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const R = '11'.repeat(32);
const jobs = JSON.parse(process.argv[2]);
for (const [file, contract, bindings] of jobs) {
  try {
    const a = compile(file, contract, JSON.parse(JSON.stringify(bindings).replaceAll('"K"', `"${K}"`).replaceAll('"R"', `"${R}"`)));
    console.log(contract, JSON.stringify(budget(a)));
  } catch (e) { console.log(contract, 'ERROR', e.message.slice(0, 400)); }
}
