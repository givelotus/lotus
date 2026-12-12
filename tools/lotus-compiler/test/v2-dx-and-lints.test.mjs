import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintContract } from '../dist/generic.js';

const CLI = new URL('../dist/generic-cli.js', import.meta.url).pathname;

test('W0701 catches indexed tx.outputs[k].value payout merge and stays silent when this.root is checked', () => {
  const unsafe = `
    contract BadIndexed {
      function spend(i: Int) {
        require(tx.outputs[i].value >= this.coin.value);
      }
    }
  `;
  const w1 = lintContract(unsafe, { contract: 'BadIndexed', bindings: {} });
  assert.ok(w1.some(d => d.code === 'W0701'), 'expected W0701 on indexed payout merge');

  const safe = `
    contract SafeIndexed {
      function spend(i: Int) {
        seen = 0;
        for inp in tx.inputs {
          if inp.requires_branch(this.root) { seen += 1; }
        }
        require(seen == 1);
        require(tx.outputs[i].value >= this.coin.value);
      }
    }
  `;
  const w2 = lintContract(safe, { contract: 'SafeIndexed', bindings: {} });
  assert.ok(!w2.some(d => d.code === 'W0701'), 'W0701 must not fire when input loop checks this.root');
});

test('W0701 accepts a payout bound to this coin\'s token: its inputs counted, its output selected by token_id', () => {
  const rules = (inputs, outputs) => `
    contract TokenRules {
      function transfer() {
        ${inputs}
        out_count = 0;
        for output in tx.outputs {
          ${outputs}
        }
        require(out_count == 1);
      }
    }
  `;
  const countsToken = `
        in_count = 0;
        for input in tx.inputs {
          if input.is_spend && input.coin.token_id == this.coin.token_id { in_count += 1; }
        }
        require(in_count == 1);`;
  const ownTokenOutput = `
          if output.token_id == this.coin.token_id {
            out_count += 1;
            require(output.value == this.coin.value);
            require(output.requires_branch(this.root));
          }`;
  const lint = source => lintContract(source, { contract: 'TokenRules', bindings: {} }).filter(d => d.code === 'W0701');

  // One input of this token and one output of this token: a coin of another token under
  // the same rules is paid by a different output, so nothing is shared.
  assert.deepEqual(lint(rules(countsToken, ownTokenOutput)), []);
  // The same with the operands the other way round and a second condition.
  assert.deepEqual(lint(rules(countsToken, ownTokenOutput.replace(
    'output.token_id == this.coin.token_id', 'output.flags == this.coin.flags && this.coin.token_id == output.token_id'))), []);

  // Without the input count, two coins of the token share the one output.
  assert.equal(lint(rules('', ownTokenOutput)).length, 1);
  // Counting this token's inputs does not bind an output of any token.
  assert.equal(lint(rules(countsToken, `
          out_count += 1;
          require(output.value == this.coin.value);`)).length, 1);
  // Nor one selected by something else, by either of two conditions, or in the else branch.
  assert.equal(lint(rules(countsToken, ownTokenOutput.replace(
    'output.token_id == this.coin.token_id', 'output.requires_branch(this.root)'))).length, 1);
  assert.equal(lint(rules(countsToken, ownTokenOutput.replace(
    'output.token_id == this.coin.token_id', 'output.token_id == this.coin.token_id || output.flags == 0'))).length, 1);
  assert.equal(lint(rules(countsToken, `
          if output.token_id == this.coin.token_id { out_count += 1; } else {
            require(output.value == this.coin.value);
          }`)).length, 1);
  // An indexed output is not one the loop selected.
  assert.equal(lint(rules(countsToken, `
          if output.token_id == this.coin.token_id {
            out_count += 1;
            require(tx.outputs[0].value == this.coin.value);
          }`)).length, 1);
});

test('W0704 catches unguarded dynamic DIV/MOD divisors and clears when guarded', () => {
  const unsafe = `
    contract BadDiv {
      function spend(a: Int, b: Int) {
        require(a / b >= 1);
      }
    }
  `;
  const w1 = lintContract(unsafe, { contract: 'BadDiv', bindings: {} });
  assert.ok(w1.some(d => d.code === 'W0704'), 'expected W0704 on unguarded divisor');

  const safe = `
    contract SafeDiv {
      function spend(a: Int, b: Int) {
        require(b != 0 && a % b == 0);
        if b > 0 { require(a / b >= 1); }
      }
    }
  `;
  const w2 = lintContract(safe, { contract: 'SafeDiv', bindings: {} });
  assert.ok(!w2.some(d => d.code === 'W0704'), 'W0704 must clear for && conjunct and if-guarded divisor');

  // Guard inside `||` or inside an `if` branch must NOT suppress W0704 outside.
  const leak = `
    contract LeakDiv {
      function spend(flag: Bool, a: Int, b: Int) {
        if flag { require(b > 0); }
        require(a / b >= 1);
      }
    }
  `;
  const w3 = lintContract(leak, { contract: 'LeakDiv', bindings: {} });
  assert.ok(w3.some(d => d.code === 'W0704'), 'W0704 must still fire when guard only lived in a conditional branch');

  const orBad = `
    contract OrDiv {
      function spend(a: Int, b: Int) {
        require(b != 0 || a / b >= 1);
      }
    }
  `;
  const w4 = lintContract(orBad, { contract: 'OrDiv', bindings: {} });
  assert.ok(w4.some(d => d.code === 'W0704'), 'W0704 must not treat || as a guard');
});

test('CLI --explain, --check, --emit-ir, and --cost work cleanly', () => {
  const explained = execFileSync(process.execPath, [CLI, '--explain', 'E0401'], { encoding: 'utf8' });
  assert.match(explained, /^E0401:/);

  const dir = mkdtempSync(join(tmpdir(), 'lotus-cli-dx-'));
  try {
    const srcPath = join(dir, 'sample.lotus');
    const optPath = join(dir, 'opts.json');
    writeFileSync(srcPath, `
      pragma edition "2026.2";
      pragma optimizer "v2";
      contract Sample {
        function spend(a: Int, b: Int) {
          require(b > 0);
          require(a / b == 5);
        }
      }
    `);
    writeFileSync(optPath, JSON.stringify({ contract: 'Sample', bindings: {} }));
    const out = execFileSync(process.execPath, [CLI, srcPath, optPath, '--check', '--emit-ir', '--cost'], { encoding: 'utf8' });
    assert.match(out, /method Sample\.spend/);
    assert.match(out, /DIV/);
    assert.match(out, /cost Sample\.spend: bytes=/);
    assert.match(out, /staticCu=/);
    assert.match(out, /OK Sample root=[0-9a-f]{64}/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
