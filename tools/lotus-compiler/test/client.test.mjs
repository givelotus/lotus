import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blake3 } from '@noble/hashes/blake3';

import {
  DEFAULT_CLIENT_FEE_PARAMETERS,
  READ_INPUT_WIRE_BYTES,
  assertValidP01Sequence,
  buildContractCallIntent,
  createContractClient,
  decodeLotusAddressToBranchRoot,
  encodeContractStateFields,
  estimateContractCallMaxFee,
  hashContractState,
  sanitizeForMessagePort,
} from '../dist/client.js';
import * as browserEntry from '../dist/browser.js';
import { compileContract } from '../dist/generic.js';
import { bytes, concat, cs, hex, tagged, unhex } from '../dist/compiler.js';
import {
  decodeStateFieldValue,
  encodePackedStruct,
  encodeSmallMap,
  stateHash,
  vmNumber,
} from '../dist/vm.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');

const PK_A = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const PK_B = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const ROOT_A = '11'.repeat(32);
const ROOT_B = '22'.repeat(32);
const TXID_A = 'aa'.repeat(32);
const networkProfiles = JSON.parse(
  readFileSync(resolve(pkgRoot, '../../docs/lotus/network-profiles/v1.json'), 'utf8'),
);
const CAIP2_TESTNET = networkProfiles.profiles[networkProfiles.signing_profiles.testnet].caip2;
const CAIP2_REGTEST = networkProfiles.profiles[networkProfiles.signing_profiles.regtest].caip2;

// Helper to encode a canonical Lotus Type-0 or Type-1 Bech32m address for testing.
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const POLYMOD_GEN = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];
const PREFIX_CONST = { xpi: 0xb70061479en, txpi: 0xadda0f1635n, rxpi: 0x8172b45d63n };
function polymod40(values) {
  let c = 1n;
  for (const v of values) {
    const top = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(v);
    for (let i = 0; i < POLYMOD_GEN.length; i++) {
      if (((top >> BigInt(i)) & 1n) === 1n) c ^= POLYMOD_GEN[i];
    }
  }
  return c;
}
function encodeLotusAddress(hrp, type, payloadBytes) {
  let p = 0n;
  for (const b of payloadBytes) p = (p << 8n) | BigInt(b);
  p <<= 4n;
  const groups = new Array(52);
  for (let i = 51; i >= 0; i--) {
    groups[i] = Number(p & 31n);
    p >>= 5n;
  }
  const data = [type, ...groups];
  const mod = polymod40([...data, 0, 0, 0, 0, 0, 0, 0, 0]) ^ PREFIX_CONST[hrp];
  for (let i = 0; i < 8; i++) {
    data.push(Number((mod >> BigInt(5 * (7 - i))) & 31n));
  }
  return `${hrp}1${data.map((d) => CHARSET[d]).join('')}`;
}

function historicalStateHash(items) {
  const payload = concat(
    cs(items.length),
    ...items.map((item) => concat(cs(item.length), item)),
  );
  return blake3(concat(new TextEncoder().encode('Lotus/v2/contractstate\0'), payload));
}

function wrapDeepProxy(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Uint8Array) {
    return new Proxy(value, {
      get(target, prop, _receiver) {
        const res = Reflect.get(target, prop, target);
        return typeof res === 'function' ? res.bind(target) : res;
      },
    });
  }
  const copy = Array.isArray(value)
    ? value.map(wrapDeepProxy)
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wrapDeepProxy(v)]));
  return new Proxy(copy, {
    get(target, prop, receiver) {
      return Reflect.get(target, prop, receiver);
    },
  });
}

// Inline FlappyPot source (canonical Lotus Edition 2026.3)
const FLAPPY_POT_SOURCE = `pragma edition "2026.3";
pragma optimizer "v2";

state inline PotState {
    last_payout_root: Bytes32,
    last_player_pk: PublicKey,
    entries: Int,
}

function amount_to_int(a: Amount): Int {
    return bin2num(num2bin(a, 16));
}

function is_zero32(x: Bytes32): Bool {
    return cat(x, num2bin(0, 0)) == num2bin(0, 32);
}

function state_output_tpl(val: Amount, next_state: StateRoot, self_root: Bytes32): Bytes(8192) {
    let hdr: Bytes(8192) = cat(num2bin(37, 1), num2bin(val, 8));
    let meta: Bytes(8192) = num2bin(282574488338689, 7);
    let idx_and_root: Bytes(8192) = cat(num2bin(0, 2), self_root);
    return cat(cat(hdr, meta), cat(bytes32(next_state), idx_and_root));
}

function payout_output_tpl(val: Amount, payout_root: Bytes32): Bytes(8192) {
    let hdr: Bytes(8192) = cat(num2bin(21, 1), num2bin(val, 8));
    let meta: Bytes(8192) = num2bin(281474976710913, 7);
    let idx_and_root: Bytes(8192) = cat(num2bin(0, 2), payout_root);
    let paths: Bytes(8192) = num2bin(257, 3);
    return cat(cat(hdr, meta), cat(idx_and_root, paths));
}

contract FlappyPot<
    creator_pk: PublicKey,
    creator_payout_root: Bytes32,
    entry_fee: Amount,
    countdown_blocks: Int
> {
    function cancel(creator_sig: Signature) {
        require(is_zero32(bytes32(this.coin.state_root)));
        require(checksig(creator_sig, creator_pk));
        require(enforce_output(payout_output_tpl(this.coin.value, creator_payout_root), amount_to_int(this.coin.value)));
    }

    function start(player_pk: PublicKey, player_payout_root: Bytes32, player_sig: Signature) {
        require(is_zero32(bytes32(this.coin.state_root)));
        require(this.coin.value == entry_fee);
        require(!is_zero32(player_payout_root));
        require(checksig(player_sig, player_pk));
        let pot: Amount = 2 * entry_fee;
        require(enforce_output(state_output_tpl(pot, PotState.hash(player_payout_root, player_pk, 2), bytes32(this.root)), amount_to_int(pot)));
    }

    function enter(
        player_pk: PublicKey,
        player_payout_root: Bytes32,
        player_sig: Signature,
        last_payout_root: Bytes32,
        last_player_pk: PublicKey,
        entries: Int
    ) {
        require(PotState.verify(last_payout_root, last_player_pk, entries));
        require(entries >= 2);
        require(!is_zero32(player_payout_root));
        require(checksig(player_sig, player_pk));
        let next_pot: Amount = this.coin.value + entry_fee;
        require(enforce_output(state_output_tpl(next_pot, PotState.hash(player_payout_root, player_pk, entries + 1), bytes32(this.root)), amount_to_int(next_pot)));
    }

    function claim(last_payout_root: Bytes32, last_player_pk: PublicKey, entries: Int) {
        require(PotState.verify(last_payout_root, last_player_pk, entries));
        require(check_sequence(1, countdown_blocks));
        require(enforce_output(payout_output_tpl(this.coin.value, last_payout_root), amount_to_int(this.coin.value)));
    }
}
`;

const STATELESS_SOURCE = `pragma edition "2026.3";
contract SimpleEscrow<owner: PublicKey> {
    function spend(sig: Signature) {
        require(checksig(sig, owner));
    }
}
`;

const MULTI_TYPE_2026_4_SOURCE = `pragma edition "2026.4";

enum Phase {
    Open,
    Locked,
    Settled
}

struct Bid {
    bidder: PublicKey,
    amount: Amount,
    memo: String(32),
}

state inline VaultState {
    id: Bytes32,
    owner: PublicKey,
    tag: Bytes(8),
    delta: Int,
    balance: Amount,
    active: Bool,
    label: String(32),
    phase: Phase,
    top_bid: Bid,
    scores: SmallMap<PublicKey, Amount, 4>,
    registry: MerkleMap<Bytes32, Amount>,
    token: TokenId,
}

contract RichVault<admin: PublicKey> {
    function ping(sig: Signature) {
        require(checksig(sig, admin));
    }
}
`;

const flappyArtifact = compileContract(FLAPPY_POT_SOURCE, {
  contract: 'FlappyPot',
  edition: '2026.3',
  bindings: {
    FlappyPot: {
      creator_pk: PK_A,
      creator_payout_root: ROOT_A,
      entry_fee: 1_000_000n,
      countdown_blocks: 10n,
    },
  },
});

const statelessArtifact = compileContract(STATELESS_SOURCE, {
  contract: 'SimpleEscrow',
  edition: '2026.3',
  bindings: { SimpleEscrow: { owner: PK_A } },
});

const richArtifact = compileContract(MULTI_TYPE_2026_4_SOURCE, {
  contract: 'RichVault',
  edition: '2026.4',
  bindings: { RichVault: { admin: PK_A } },
});

// Load real ChessGame template if sibling lotus-samples repo is present; otherwise synthesize a ChessState artifact.
const CHESS_TEMPLATE_PATH = resolve(pkgRoot, '../../../lotus-samples/apps/chess/contracts/dist/ChessGame.template.json');
const chessArtifact = existsSync(CHESS_TEMPLATE_PATH)
  ? JSON.parse(readFileSync(CHESS_TEMPLATE_PATH, 'utf8'))
  : compileContract(
      `pragma edition "2026.3";
state inline ChessState {
    board: Bytes(64),
    turn: Int,
    black_pk: PublicKey,
    black_payout_root: Bytes32,
    castling: Int,
    en_passant_sq: Int,
    halfmove_clock: Int,
}
contract ChessGame<white_pk: PublicKey> {
    function move(sig: Signature) { require(checksig(sig, white_pk)); }
}`,
      { contract: 'ChessGame', edition: '2026.3', bindings: { ChessGame: { white_pk: PK_A } } },
    );

test('hashContractState matches vm.stateHash byte-for-byte for FlappyPot (reset & historical)', () => {
  const potState = {
    last_payout_root: ROOT_B,
    last_player_pk: PK_B,
    entries: 3n,
  };

  const fields = encodeContractStateFields(flappyArtifact, potState);
  assert.equal(fields.length, 3);
  assert.deepEqual(fields[0], unhex(ROOT_B));
  assert.deepEqual(fields[1], unhex(PK_B));
  assert.deepEqual(fields[2], vmNumber(3n, 16));

  const expectedReset = hex(stateHash([unhex(ROOT_B), unhex(PK_B), vmNumber(3n, 16)]));
  const expectedHistorical = hex(historicalStateHash([unhex(ROOT_B), unhex(PK_B), vmNumber(3n, 16)]));

  assert.equal(hashContractState(flappyArtifact, potState), expectedReset);
  assert.equal(hashContractState(flappyArtifact, potState, { commitmentProfile: 'reset' }), expectedReset);
  assert.equal(hashContractState(flappyArtifact, potState, { commitmentProfile: 'historical' }), expectedHistorical);
  assert.notEqual(expectedReset, expectedHistorical);
});

test('hashContractState matches vm.stateHash byte-for-byte for ChessGame (reset & historical)', () => {
  const boardHex = '0402030506030204' + '01'.repeat(8) + '00'.repeat(32) + '07'.repeat(8) + '0a08090b0c09080a';
  const chessState = {
    board: boardHex,
    turn: 0,
    black_pk: PK_B,
    black_payout_root: ROOT_B,
    castling: 15,
    en_passant_sq: -1,
    halfmove_clock: 0,
  };

  const expectedItems = [
    unhex(boardHex),
    vmNumber(0n, 16),
    unhex(PK_B),
    unhex(ROOT_B),
    vmNumber(15n, 16),
    vmNumber(-1n, 16),
    vmNumber(0n, 16),
  ];
  const expectedReset = hex(stateHash(expectedItems));
  const expectedHistorical = hex(historicalStateHash(expectedItems));

  assert.equal(hashContractState(chessArtifact, chessState), expectedReset);
  assert.equal(hashContractState(chessArtifact, chessState, { commitmentProfile: 'historical' }), expectedHistorical);
});

test('hashContractState matches vm.stateHash for Edition 2026.4 multi-type schema & round-trips decodeStateFieldValue', () => {
  const richState = {
    id: ROOT_A,
    owner: PK_A,
    tag: 'deadbeef',
    delta: -42n,
    balance: 500_000n,
    active: true,
    label: 'lotus-vault',
    phase: 'Locked',
    top_bid: { bidder: PK_B, amount: 250_000n, memo: 'first' },
    scores: [
      { key: unhex(PK_A), value: 100n },
      { key: unhex(PK_B), value: 200n },
    ],
    registry: ROOT_B,
    token: '33'.repeat(32),
  };

  const fields = encodeContractStateFields(richArtifact, richState);
  const expectedItems = [
    unhex(ROOT_A),
    unhex(PK_A),
    unhex('deadbeef'),
    vmNumber(-42n, 16),
    vmNumber(500_000n, 16),
    vmNumber(1n, 16),
    new TextEncoder().encode('lotus-vault'),
    vmNumber(1n, 16),
    encodePackedStruct('Bid', richState.top_bid, richArtifact.types),
    encodeSmallMap('SmallMap<PublicKey, Amount, 4>', richState.scores, richArtifact.types),
    unhex(ROOT_B),
    unhex('33'.repeat(32)),
  ];

  assert.equal(fields.length, expectedItems.length);
  for (let i = 0; i < fields.length; i++) {
    assert.deepEqual(fields[i], expectedItems[i], `field ${i} mismatch`);
  }
  assert.equal(hashContractState(richArtifact, richState), hex(stateHash(expectedItems)));
  assert.equal(
    hashContractState(richArtifact, richState, { commitmentProfile: 'historical' }),
    hex(historicalStateHash(expectedItems)),
  );

  // Verify decodeStateFieldValue round-trip on enum, struct, string, int, bool
  assert.equal(decodeStateFieldValue('Int', fields[3], richArtifact.types), -42n);
  assert.equal(decodeStateFieldValue('Amount', fields[4], richArtifact.types), 500_000n);
  assert.equal(decodeStateFieldValue('Bool', fields[5], richArtifact.types), true);
  assert.deepEqual(decodeStateFieldValue('Phase', fields[7], richArtifact.types), { tag: 1, variant: 'Locked' });
});

test('hashContractState supports artifact.semantics.state schema override', () => {
  const customArtifact = {
    ...statelessArtifact,
    semantics: {
      state: {
        name: 'CustomState',
        fields: [
          { name: 'nonce', type: 'Int' },
          { name: 'recipient', type: 'Bytes32' },
        ],
      },
    },
  };
  const h = hashContractState(customArtifact, { nonce: 7, recipient: ROOT_A });
  assert.equal(h, hex(stateHash([vmNumber(7n, 16), unhex(ROOT_A)])));
});

test('hostile input rejections: state schema validation fails closed', () => {
  const valid = { last_payout_root: ROOT_A, last_player_pk: PK_A, entries: 2n };

  // Missing field
  assert.throws(() => hashContractState(flappyArtifact, { last_payout_root: ROOT_A, entries: 2n }), /Missing required field/);
  // Extra unknown field
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, sneaky: 1n }), /Unknown extra field/);
  // Wrong byte lengths (31B and 33B for Bytes32 / PublicKey)
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, last_payout_root: '11'.repeat(31) }), /32 bytes/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, last_player_pk: '11'.repeat(33) }), /32 bytes/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, last_player_pk: new Uint8Array(31) }), /32 bytes/);
  // Invalid hex
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, last_payout_root: '0x' + ROOT_A }), /hexadecimal/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, last_payout_root: 'zz'.repeat(32) }), /hexadecimal/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, last_payout_root: '1'.repeat(63) }), /hexadecimal/);
  // Non-integer numbers: NaN, Infinity, -Infinity, float, unsafe integer
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: Number.NaN }), /safe integer/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: Number.POSITIVE_INFINITY }), /safe integer/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: Number.NEGATIVE_INFINITY }), /safe integer/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: 2.5 }), /safe integer/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: Number.MAX_SAFE_INTEGER + 1 }), /safe integer/);
  // Non-canonical decimal strings
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: '02' }), /canonical/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: '+2' }), /canonical/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: '-0' }), /canonical/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: ' 2 ' }), /canonical/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: '' }), /canonical/);
  // Out-of-range int128
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: 1n << 127n }), /int128/);
  assert.throws(() => hashContractState(flappyArtifact, { ...valid, entries: -(1n << 127n) - 1n }), /int128/);
  // Negative Amount
  const amountArtifact = {
    ...statelessArtifact,
    semantics: { state: { name: 'AmtState', fields: [{ name: 'amt', type: 'Amount' }] } },
  };
  assert.throws(() => hashContractState(amountArtifact, { amt: -1n }), /cannot be negative/);
  assert.throws(() => hashContractState(amountArtifact, { amt: -5 }), /cannot be negative/);
  // Stateless artifact
  assert.throws(() => hashContractState(statelessArtifact, { x: 1n }), /does not declare an inline state schema/);
  // Unsupported commitmentProfile
  assert.throws(() => hashContractState(flappyArtifact, valid, { commitmentProfile: 'legacy' }), /Unsupported commitment profile/);
});

test('createContractClient: fund, call (start/enter/claim), payToAddress, and allowance', () => {
  const client = createContractClient(flappyArtifact, { caip2: CAIP2_TESTNET });
  assert.equal(client.contract, 'FlappyPot');
  assert.equal(client.branchRoot, flappyArtifact.policy.root);

  // 1. Fund Phase 1 (stateless UTXO) — CU-metered maxFeeAtoms covers real 1-3 input Vase funding fees
  const fundIntent = client.fund({ value: 1_000_000n });
  assert.equal(fundIntent.kind, 'contractCall');
  assert.equal(fundIntent.caip2, CAIP2_TESTNET);
  assert.deepEqual(fundIntent.contractInputs, []);
  assert.equal(fundIntent.outputs.length, 1);
  assert.equal(fundIntent.outputs[0].value, 1_000_000n);
  assert.deepEqual(fundIntent.outputs[0].branches, [client.branchRoot]);
  assert.deepEqual(fundIntent.outputs[0].paths, [[0]]);
  assert.equal('stateRoot' in fundIntent.outputs[0], false);
  assert.ok(fundIntent.maxFeeAtoms > 22_640n, `fund maxFeeAtoms (${fundIntent.maxFeeAtoms}) must cover 1-3 input Vase funding fees`);
  assert.ok(fundIntent.maxFeeAtoms < 100_000n, `fund maxFeeAtoms (${fundIntent.maxFeeAtoms}) should stay sane`);

  // Fund respects baseFeeOpts overrides and explicit CAIP-2 (including reversed regtest CAIP-2)
  const highRateClient = createContractClient(flappyArtifact, {
    caip2: CAIP2_REGTEST,
    feeRateAtomsPerKCu: 20_000n,
  });
  const highRateFund = highRateClient.fund({ value: 1_000_000n });
  assert.equal(highRateFund.caip2, CAIP2_REGTEST);
  assert.ok(highRateFund.maxFeeAtoms > fundIntent.maxFeeAtoms);

  // 2. Phase 1 -> Phase 2: start (stateless input -> stateful output)
  const startState = { last_payout_root: ROOT_B, last_player_pk: PK_B, entries: 2n };
  const startIntent = client.call('start', {
    input: { prevTxid: TXID_A, prevIndex: 0, value: 1_000_000n },
    args: { player_pk: PK_B, player_payout_root: ROOT_B, player_sig: null },
    outputs: [{ continue: true, value: 2_000_000n, state: startState }],
  });
  assert.equal(startIntent.method, 'start');
  assert.equal(startIntent.args.player_sig, null);
  assert.equal(startIntent.contractInputs[0].sequence, 0xffffffff);
  assert.equal('stateRoot' in startIntent.contractInputs[0].coin, false);
  assert.equal(startIntent.outputs[0].stateRoot, client.hashState(startState));
  assert.ok(startIntent.maxFeeAtoms > 40_271n);

  // 3. Phase 2: enter (stateful input -> stateful output via value + nextState shorthand)
  const enterState = { last_payout_root: ROOT_A, last_player_pk: PK_A, entries: 3n };
  const enterIntent = client.call('enter', {
    input: { prevTxid: TXID_A, prevIndex: 0, value: 2_000_000n, state: startState },
    args: {
      player_pk: PK_A,
      player_payout_root: ROOT_A,
      player_sig: null,
      last_payout_root: ROOT_B,
      last_player_pk: PK_B,
      entries: 2n,
    },
    value: 3_000_000n,
    nextState: enterState,
  });
  assert.equal(enterIntent.contractInputs[0].coin.stateRoot, client.hashState(startState));
  assert.equal(enterIntent.outputs[0].stateRoot, client.hashState(enterState));
  assert.deepEqual(enterIntent.outputs[0].branches, [client.branchRoot]);

  // 4. Phase 2 terminal: claim with relative sequence + payToAddress (Type-0 & Type-1 Bech32m)
  const type0Addr = encodeLotusAddress('txpi', 0, unhex(ROOT_A));
  assert.equal(decodeLotusAddressToBranchRoot(type0Addr), ROOT_A);

  const keyhash = unhex(ROOT_B);
  const type1Addr = encodeLotusAddress('txpi', 1, keyhash);
  const expectedType1Program = concat(Uint8Array.of(0x7a, 0xba, 0x20), keyhash, Uint8Array.of(0x92, 0xbb));
  const expectedType1Root = hex(tagged('branch', concat(Uint8Array.of(0), bytes(expectedType1Program))));
  assert.equal(decodeLotusAddressToBranchRoot(type1Addr), expectedType1Root);

  const claimIntent = client.call('claim', {
    input: { prevTxid: TXID_A, prevIndex: 0, value: 3_000_000n, state: enterState },
    sequence: 10,
    args: { last_payout_root: ROOT_A, last_player_pk: PK_A, entries: 3n },
    outputs: [{ payToAddress: type0Addr, value: 3_000_000n }],
  });
  assert.equal(claimIntent.contractInputs[0].sequence, 10);
  assert.deepEqual(claimIntent.outputs[0].branches, [ROOT_A]);
  assert.deepEqual(claimIntent.outputs[0].paths, [[0]]);
  assert.equal('stateRoot' in claimIntent.outputs[0], false);

  // 5. Allowance scoped to ['enter'] only
  const allowance = client.allowance({
    methods: ['enter'],
    entryValueAtoms: 1_000_000n,
    maxEntries: 5,
    label: 'FlappyPot quick re-entry',
  });
  assert.deepEqual(allowance.allowedKinds, ['contractCall']);
  assert.deepEqual(allowance.allowedBranchRoots, [client.branchRoot]);
  assert.deepEqual(allowance.allowedMethods, ['enter']);
  assert.ok(allowance.maxPerTxAtoms > 1_040_271n);
  assert.equal(allowance.maxTotalAtoms, allowance.maxPerTxAtoms * 5n);
  assert.equal(allowance.label, 'FlappyPot quick re-entry');
});

test('hostile call rejections: null non-sig arg, invalid method, bad sequence, stateless state, maxFeeAtoms <= 0', () => {
  const client = createContractClient(flappyArtifact);
  const statelessClient = createContractClient(statelessArtifact);
  const validInput = { prevTxid: TXID_A, prevIndex: 0, value: 1_000_000n };

  // null non-signature arg rejected
  assert.throws(
    () =>
      client.call('start', {
        input: validInput,
        args: { player_pk: null, player_payout_root: ROOT_B, player_sig: null },
        outputs: [{ payToRoot: ROOT_A, value: 1_000_000n }],
      }),
    /cannot be null/,
  );

  // Invalid method name rejected
  assert.throws(
    () =>
      client.call('nonexistent', {
        input: validInput,
        args: {},
        outputs: [{ payToRoot: ROOT_A, value: 1_000_000n }],
      }),
    /has no method/,
  );

  // Bad sequence encodings rejected (e.g. (1000 << 8) | 1 overflows 16-bit lock value, bit 16 set, bit 31 set)
  assert.throws(() => assertValidP01Sequence((1000 << 8) | 1), /Invalid P01 sequence/);
  assert.throws(() => assertValidP01Sequence(0x00010000), /Invalid P01 sequence/);
  assert.throws(() => assertValidP01Sequence(0x80000000), /Invalid P01 sequence/);
  assert.throws(
    () =>
      client.call('claim', {
        input: { ...validInput, state: { last_payout_root: ROOT_A, last_player_pk: PK_A, entries: 2n } },
        sequence: (1000 << 8) | 1,
        args: { last_payout_root: ROOT_A, last_player_pk: PK_A, entries: 2n },
        outputs: [{ payToRoot: ROOT_A, value: 1_000_000n }],
      }),
    /Invalid P01/,
  );
  // Valid sequences pass
  assert.equal(assertValidP01Sequence(0), 0);
  assert.equal(assertValidP01Sequence(10), 10);
  assert.equal(assertValidP01Sequence(0x40000a), 0x40000a);
  assert.equal(assertValidP01Sequence(0xffffffff), 0xffffffff);

  // Stateless artifact rejects state
  assert.throws(
    () => statelessClient.fund({ value: 1_000_000n, state: { foo: 1n } }),
    /does not declare an inline state schema/,
  );

  // maxFeeAtoms <= 0n rejected
  assert.throws(
    () =>
      client.call('cancel', {
        input: validInput,
        args: { creator_sig: null },
        outputs: [{ payToRoot: ROOT_A, value: 1_000_000n }],
        maxFeeAtoms: 0n,
      }),
    /greater than zero/,
  );
  assert.throws(
    () =>
      client.call('cancel', {
        input: validInput,
        args: { creator_sig: null },
        outputs: [{ payToRoot: ROOT_A, value: 1_000_000n }],
        maxFeeAtoms: -50n,
      }),
    /greater than zero/,
  );
});

test('recursive Vue-style Proxy wrapping artifact, args, and state is sanitized for structuredClone / MessagePort', () => {
  const proxiedArtifact = wrapDeepProxy(flappyArtifact);
  const proxiedArgs = wrapDeepProxy({
    player_pk: unhex(PK_B),
    player_payout_root: ROOT_B,
    player_sig: null,
  });
  const proxiedState = wrapDeepProxy({
    last_payout_root: ROOT_B,
    last_player_pk: PK_B,
    entries: 2n,
  });

  // Confirm raw Proxy actually fails structuredClone in this runtime
  assert.throws(() => structuredClone(proxiedArtifact));

  const payload = buildContractCallIntent(proxiedArtifact, 'start', {
    caip2: CAIP2_TESTNET,
    input: wrapDeepProxy({ prevTxid: TXID_A, prevIndex: 0, value: 1_000_000n }),
    args: proxiedArgs,
    outputs: wrapDeepProxy([{ continue: true, value: 2_000_000n, state: proxiedState }]),
  });

  const cloned = structuredClone(payload);
  assert.equal(cloned.kind, 'contractCall');
  assert.equal(cloned.method, 'start');
  assert.deepEqual(cloned.args.player_pk, unhex(PK_B));
  assert.equal(cloned.args.player_sig, null);
  assert.equal(cloned.outputs[0].stateRoot, hashContractState(flappyArtifact, proxiedState));

  // Circular reference fails cleanly
  const circ = {};
  circ.self = circ;
  assert.throws(() => sanitizeForMessagePort(circ), /Circular reference/);
});

test('estimateContractCallMaxFee exceeds 40,271 atoms for FlappyPot and covers all ChessGame branches with sane headroom', () => {
  assert.equal(DEFAULT_CLIENT_FEE_PARAMETERS.relayAtomsPerKcu, 10_000n);

  for (const m of flappyArtifact.methods) {
    const est = estimateContractCallMaxFee(flappyArtifact, m.name);
    assert.ok(est.maxFeeAtoms > 40_271n, `FlappyPot.${m.name} maxFeeAtoms (${est.maxFeeAtoms}) must exceed 40,271`);
    assert.ok(est.maxFeeAtoms < 250_000n, `FlappyPot.${m.name} maxFeeAtoms (${est.maxFeeAtoms}) should stay sane (< 0.25 XPI)`);
  }

  for (const m of chessArtifact.methods) {
    const est = estimateContractCallMaxFee(chessArtifact, m.name);
    assert.ok(est.maxFeeAtoms >= est.baseFeeAtoms, `ChessGame.${m.name} maxFeeAtoms must cover baseFeeAtoms`);
    assert.ok(est.maxFeeAtoms > 25_000n, `ChessGame.${m.name} maxFeeAtoms (${est.maxFeeAtoms}) should have real CU headroom`);
    assert.ok(est.maxFeeAtoms < 500_000n, `ChessGame.${m.name} maxFeeAtoms (${est.maxFeeAtoms}) should stay sane (< 0.5 XPI)`);
  }

  // Reject safetyMarginBps < 10000
  assert.throws(
    () => estimateContractCallMaxFee(flappyArtifact, 'enter', { safetyMarginBps: 9999 }),
    /safetyMarginBps/,
  );
});

test('browser-bundle cleanliness: dist/client.js and dist/browser.js have zero node:* imports or Buffer usage', () => {
  for (const rel of ['dist/client.js', 'dist/browser.js']) {
    const raw = readFileSync(resolve(pkgRoot, rel), 'utf8');
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.equal(/['"]node:/.test(codeOnly), false, `${rel} must not contain node:* imports`);
    assert.equal(/\bBuffer\b/.test(codeOnly), false, `${rel} must not reference Node Buffer`);
  }
  // Verify browser entry re-exports client API
  assert.equal(typeof browserEntry.createContractClient, 'function');
  assert.equal(typeof browserEntry.buildContractCallIntent, 'function');
  assert.equal(typeof browserEntry.encodeContractStateFields, 'function');
  assert.equal(typeof browserEntry.hashContractState, 'function');
  assert.equal(typeof browserEntry.estimateContractCallMaxFee, 'function');
  assert.equal(typeof browserEntry.sanitizeForMessagePort, 'function');
});

test('String(N) method args emit UTF-8 Uint8Array for Vase wire parity', () => {
  const stringContract = compileContract(
    `pragma edition "2026.4";
contract MemoVault<owner: PublicKey> {
    function note(label: String(32), sig: Signature) {
        require(label == "hello lotus!");
        require(checksig(sig, owner));
    }
}`,
    { contract: 'MemoVault', edition: '2026.4', bindings: { MemoVault: { owner: PK_A } } },
  );
  const memoClient = createContractClient(stringContract, { caip2: CAIP2_TESTNET });
  const intent = memoClient.call('note', {
    input: { prevTxid: TXID_A, prevIndex: 0, value: 1_000_000n },
    args: { label: 'hello lotus!', sig: null },
    outputs: [{ payToRoot: ROOT_A, value: 1_000_000n }],
  });
  assert.ok(intent.args.label instanceof Uint8Array, 'String(N) arg must be emitted as Uint8Array');
  assert.deepEqual(intent.args.label, new TextEncoder().encode('hello lotus!'));
  assert.equal(intent.args.sig, null);
  // Ensure structuredClone succeeds
  const cloned = structuredClone(intent);
  assert.deepEqual(cloned.args.label, new TextEncoder().encode('hello lotus!'));
});

// ---------------------------------------------------------------------------
// Arguments of the BLS12-381, ML-DSA and modular builtins (edition 2026.5)
// ---------------------------------------------------------------------------

const { galleryArtifacts, galleryCalls } = await import('./node-static-cost/gallery-calls.mjs');
const { evaluateScript } = await import('../dist/vm.js');
const { checkArgEncoding, ARG_ENCODING_LENGTHS } = await import('../dist/client.js');
const gallery = galleryArtifacts();
const groth16Fixture = JSON.parse(readFileSync(resolve(pkgRoot, 'examples/gallery/bls12-381/groth16-fixture.json'), 'utf8'));
const le32Hex = (n) => { let v = BigInt(n), s = ''; for (let i = 0; i < 32; i++) { s += Number(v & 0xffn).toString(16).padStart(2, '0'); v >>= 8n; } return s; };
const groth16Args = () => ({ a: groth16Fixture.proof.a, b: groth16Fixture.proof.b, c: groth16Fixture.proof.c, input: le32Hex(groth16Fixture.public_inputs[0]) });
const coinInput = { prevTxid: TXID_A, prevIndex: 0, value: 1_000_000n };

test('artifacts name the encoding of arguments that reach BLS, ML-DSA and modular operands', () => {
  assert.deepEqual(gallery.groth16.methods[0].args.map((a) => a.encoding), ['bls12-381-g1', 'bls12-381-g2', 'bls12-381-g1', 'bls12-381-scalar']);
  assert.deepEqual(gallery.mldsa.methods[0].args, [{ name: 'signature', type: 'Bytes(2420)', encoding: 'ml-dsa-44-signature', signs: { sighash: 0, key: 'owner' } }]);
  assert.deepEqual(gallery.rsa.methods[0].args, [{ name: 'signature', type: 'Bytes(8192)', encoding: 'lotus-number' }]);
  // A contract without those builtins keeps its artifact unchanged.
  const plain = compileContract('contract P { function spend(x: Bytes(48)) { require(size(x) == 48); } }', { contract: 'P', bindings: { P: {} } });
  assert.deepEqual(plain.methods[0].args, [{ name: 'x', type: 'Bytes(48)' }]);
});

test('a Groth16-verified call goes through createContractClient and its arguments verify', () => {
  const client = createContractClient(gallery.groth16, { caip2: CAIP2_TESTNET });
  const intent = client.call('spend', { input: coinInput, args: groth16Args(), outputs: [{ payToRoot: ROOT_A, value: 990_000n }] });
  assert.equal(intent.method, 'spend');
  const order = gallery.groth16.methods[0].args.map((a) => unhex(intent.args[a.name]));
  assert.deepEqual(evaluateScript(unhex(gallery.groth16.methods[0].scriptHex), order).stack, [vmNumber(1n)]);
  assert.ok(intent.maxFeeAtoms >= client.estimateMaxFee('spend').baseFeeAtoms);
});

test('BLS arguments fail closed on length, flags, coordinates and scalars', () => {
  const client = createContractClient(gallery.groth16);
  const call = (patch) => client.call('spend', { input: coinInput, args: { ...groth16Args(), ...patch }, outputs: [{ payToRoot: ROOT_A, value: 1n }] });
  assert.throws(() => call({ a: groth16Fixture.proof.a.slice(2) }), /exactly 48 bytes/);
  assert.throws(() => call({ b: groth16Fixture.proof.b + '00' }), /96 bytes/);
  assert.throws(() => call({ b: groth16Fixture.proof.b.slice(2) }), /exactly 96 bytes/);
  const uncompressed = (Number.parseInt(groth16Fixture.proof.a.slice(0, 2), 16) & 0x7f).toString(16).padStart(2, '0') + groth16Fixture.proof.a.slice(2);
  assert.throws(() => call({ a: uncompressed }), /compressed point/);
  assert.throws(() => call({ c: 'c0' + '00'.repeat(46) + '01' }), /point at infinity/);
  assert.throws(() => call({ c: '9f' + 'ff'.repeat(47) }), /field modulus/);
  assert.throws(() => call({ input: 'ff'.repeat(32) }), /group order/);
  // The canonical point at infinity passes the form check (the VM decides the rest).
  checkArgEncoding('bls12-381-g1', unhex('c0' + '00'.repeat(47)), 'g1');
  assert.throws(() => checkArgEncoding('bls12-381-g7', new Uint8Array(48), 'x'), /does not know/);
  assert.equal(ARG_ENCODING_LENGTHS['ml-dsa-65-signature'], 3309);
});

test('ML-DSA-87 (algorithm 6) keys and signatures have their FIPS 204 lengths', () => {
  assert.equal(ARG_ENCODING_LENGTHS['ml-dsa-87-public-key'], 2592);
  assert.equal(ARG_ENCODING_LENGTHS['ml-dsa-87-signature'], 4627);
  checkArgEncoding('ml-dsa-87-public-key', new Uint8Array(2592), 'k');
  checkArgEncoding('ml-dsa-87-signature', new Uint8Array(4627), 's');
  assert.throws(() => checkArgEncoding('ml-dsa-87-public-key', new Uint8Array(2591), 'k'), /exactly 2592 bytes/);
  assert.throws(() => checkArgEncoding('ml-dsa-87-signature', new Uint8Array(4628), 's'), /exactly 4627 bytes/);
  // A constant algorithm 6 marks the signature and the key argument.
  const artifact = compileContract(`pragma edition "2026.5";
contract C { function spend(k: Bytes(2592), s: Bytes(4627)) { require(checkdatasig(s, bytes32(sighash(0)), k, 6)); } }`,
  { contract: 'C', bindings: { C: {} } });
  assert.deepEqual(artifact.methods[0].args.map((a) => a.encoding), ['ml-dsa-87-public-key', 'ml-dsa-87-signature']);
  assert.deepEqual(artifact.methods[0].args[1].signs, { sighash: 0 });
  const client = createContractClient(artifact);
  const call = (k, s) => client.call('spend', { input: coinInput, args: { k, s }, outputs: [{ payToRoot: ROOT_A, value: 1n }] });
  assert.throws(() => call('11'.repeat(2592), '11'.repeat(4626)), /exactly 4627 bytes/);
  assert.throws(() => call('11'.repeat(2591), '11'.repeat(4627)), /exactly 2592 bytes/);
  assert.equal(call('11'.repeat(2592), '11'.repeat(4627)).args.s, '11'.repeat(4627));
});

test('an ML-DSA signature argument has its exact length and is not wallet-filled by default', () => {
  const client = createContractClient(gallery.mldsa);
  const call = (signature, extra = {}) => client.call('spend', { input: coinInput, args: { signature }, outputs: [{ payToRoot: ROOT_A, value: 1n }], ...extra });
  assert.throws(() => call('11'.repeat(2419)), /exactly 2420 bytes/);
  assert.throws(() => call(null), /cannot be null: pass the signature, or list "ml-dsa-44-signature"/);
  assert.equal(call(null, { walletSignatureEncodings: ['ml-dsa-44-signature'] }).args.signature, null);
  assert.throws(() => call(null, { walletSignatureEncodings: ['ml-dsa-65-signature'] }), /cannot be null/);
  assert.equal(call('11'.repeat(2420)).args.signature, '11'.repeat(2420));
  // A signature whose message is not a sighash cannot be filled by any wallet.
  const custom = compileContract(`pragma edition "2026.5";
contract C<owner: Bytes(1312)> { function spend(m: Bytes32, s: Bytes(2420)) { require(checkdatasig(s, m, owner, 4)); } }`,
  { contract: 'C', bindings: { C: { owner: '00'.repeat(1312) } } });
  assert.deepEqual(custom.methods[0].args[1], { name: 's', type: 'Bytes(2420)', encoding: 'ml-dsa-44-signature' });
  assert.throws(() => createContractClient(custom).call('spend', { input: coinInput, args: { m: ROOT_A, s: null }, outputs: [{ payToRoot: ROOT_A, value: 1n }], walletSignatureEncodings: ['ml-dsa-44-signature'] }), /does not say what it signs/);
});

test('a modular operand is a Lotus number of at most 1,024 bytes', () => {
  const client = createContractClient(gallery.rsa);
  const call = (signature) => client.call('spend', { input: coinInput, args: { signature }, outputs: [{ payToRoot: ROOT_A, value: 1n }] });
  assert.equal(call('01'.repeat(257)).args.signature, '01'.repeat(257));
  assert.throws(() => call('01'.repeat(1025)), /exceeds 1024 bytes/);
});

test('estimateContractCallMaxFee stays above the node charge for BLS, ML-DSA, modular and SHRINCS methods', () => {
  // fixtures/node-static-cost.json holds the node's size-pass charge for these
  // scripts at these argument sizes (test/node-static-cost/generate.mjs).
  const { vectors } = JSON.parse(readFileSync(resolve(here, 'fixtures/node-static-cost.json'), 'utf8'));
  const charge = (c) => vectors.find(([s, z, i, o]) => s === c.scriptHex && z.join() === c.sizes.join() && i === c.inputs && o === c.outputs)?.[4];
  const calls = galleryCalls();
  for (const [name, call] of [['groth16', calls[0]], ['mldsa', calls[1]], ['rsa', calls[2]], ['shrincs', calls[4]]]) {
    const node = charge(call);
    assert.equal(typeof node, 'number', `${name}: no node charge in the fixture`);
    const estimate = estimateContractCallMaxFee(gallery[name], 'spend');
    assert.ok(estimate.scriptCu >= BigInt(node), `${name}: estimate ${estimate.scriptCu} below the node's ${node}`);
    assert.ok(estimate.maxFeeAtoms >= estimate.baseFeeAtoms);
  }
  // A real RSA-2048 signature is 257 bytes; the estimate priced 1,024.
  assert.ok(BigInt(charge(calls[3])) <= estimateContractCallMaxFee(gallery.rsa, 'spend').scriptCu);
});

// ---------------------------------------------------------------------------
// Read-only inputs (input kind 05) in @givelotus/compiler/client
// ---------------------------------------------------------------------------

test('estimateContractCallMaxFee budgets 41 wire bytes (82 CU) per read with no script CU or dust credit', () => {
  assert.equal(READ_INPUT_WIRE_BYTES, 41);
  assert.equal(browserEntry.READ_INPUT_WIRE_BYTES, 41);

  const feeOpts = {
    feeRateAtomsPerKCu: 10_000n,
    extraInputs: 2,
    outputCount: 3,
    safetyMarginBps: 20_000n,
    minMaxFeeAtoms: 1n,
  };
  const base = estimateContractCallMaxFee(flappyArtifact, 'enter', feeOpts);
  const one = estimateContractCallMaxFee(flappyArtifact, 'enter', { ...feeOpts, readCount: 1 });
  const two = estimateContractCallMaxFee(flappyArtifact, 'enter', { ...feeOpts, readCount: 2 });

  assert.equal(one.wireBytes - base.wireBytes, 41);
  assert.equal(two.wireBytes - base.wireBytes, 82);
  assert.equal(one.scriptCu, base.scriptCu);
  assert.equal(two.scriptCu, base.scriptCu);
  assert.equal(one.transactionCostCu - base.transactionCostCu, 82n);
  assert.equal(two.transactionCostCu - base.transactionCostCu, 164n);
  // At 10,000 atoms/kCU (= 10 atoms/CU, 2 CU/wire byte => 20 atoms/wire byte), 1 read adds 820 atoms base fee.
  assert.equal(one.baseFeeAtoms - base.baseFeeAtoms, 820n);
  assert.equal(two.baseFeeAtoms - base.baseFeeAtoms, 1_640n);
  assert.equal(one.maxFeeAtoms - base.maxFeeAtoms, 1_640n);
  assert.equal(two.maxFeeAtoms - base.maxFeeAtoms, 3_280n);

  // Even when consuming inputs exceed outputs, reads do not earn dust removal credit.
  const discountOpts = {
    feeRateAtomsPerKCu: 10_000n,
    floorAtomsPerKCu: 1_000n,
    extraInputs: 2, // 3 consuming inputs vs 1 output -> removal discount capped at 2 * 546
    outputCount: 1,
    minMaxFeeAtoms: 1n,
  };
  const discBase = estimateContractCallMaxFee(flappyArtifact, 'enter', discountOpts);
  const discOne = estimateContractCallMaxFee(flappyArtifact, 'enter', { ...discountOpts, readCount: 1 });
  assert.equal(discOne.baseFeeAtoms - discBase.baseFeeAtoms, 820n);

  // Boundary: totalInputs (1 + extraInputs) + readCount === 256 succeeds; 257 throws.
  const atCap = estimateContractCallMaxFee(flappyArtifact, 'enter', { extraInputs: 2, readCount: 253 });
  assert.equal(atCap.wireBytes - base.wireBytes, 253 * 41);
  assert.throws(
    () => estimateContractCallMaxFee(flappyArtifact, 'enter', { extraInputs: 2, readCount: 254 }),
    /exceeds the C06 cap of 256/,
  );

  // Invalid readCount values reject.
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => estimateContractCallMaxFee(flappyArtifact, 'enter', { readCount: bad }),
      /readCount/,
    );
  }
});

test('client.call and buildContractCallIntent normalize reads, include read wire fees, and reject invalid/duplicate/excess reads', () => {
  const client = createContractClient(flappyArtifact, { caip2: CAIP2_TESTNET });
  const readTx1 = 'BB'.repeat(32);
  const readTx2 = unhex('cc'.repeat(32));
  const baseCall = {
    input: { prevTxid: TXID_A, prevIndex: 0, value: 1_000_000n },
    args: { creator_sig: null },
    outputs: [{ payToRoot: ROOT_A, value: 990_000n }],
  };

  // No reads and empty reads omit the `reads` property and yield identical maxFeeAtoms.
  const plain = client.call('cancel', baseCall);
  const emptyReads = client.call('cancel', { ...baseCall, reads: [] });
  assert.equal('reads' in plain, false);
  assert.equal('reads' in emptyReads, false);
  assert.equal(emptyReads.maxFeeAtoms, plain.maxFeeAtoms);

  // Reads normalize uppercase hex and Uint8Array to 64-char lowercase hex, increase maxFeeAtoms, and survive structuredClone.
  const withReads = client.call('cancel', {
    ...baseCall,
    reads: wrapDeepProxy([
      { prevTxid: readTx1, prevIndex: 1 },
      { prevTxid: readTx2, prevIndex: 2 },
    ]),
  });
  assert.deepEqual(withReads.reads, [
    { prevTxid: 'bb'.repeat(32), prevIndex: 1 },
    { prevTxid: 'cc'.repeat(32), prevIndex: 2 },
  ]);
  const cloned = structuredClone(withReads);
  assert.deepEqual(cloned.reads, withReads.reads);
  assert.equal(withReads.maxFeeAtoms - plain.maxFeeAtoms, 3_280n);

  // Direct buildContractCallIntent also forwards reads.
  const direct = buildContractCallIntent(flappyArtifact, 'cancel', {
    ...baseCall,
    reads: [{ prevTxid: readTx1, prevIndex: 0 }],
  });
  assert.deepEqual(direct.reads, [{ prevTxid: 'bb'.repeat(32), prevIndex: 0 }]);
  assert.equal(direct.maxFeeAtoms - plain.maxFeeAtoms, 1_640n);

  // Reject duplicate outpoints across contractInputs and reads (including case-insensitive hex).
  assert.throws(
    () =>
      client.call('cancel', {
        ...baseCall,
        reads: [{ prevTxid: TXID_A.toUpperCase(), prevIndex: 0 }],
      }),
    /Duplicate outpoint/,
  );
  // Same prevTxid with different prevIndex is allowed.
  const diffVout = client.call('cancel', {
    ...baseCall,
    reads: [{ prevTxid: TXID_A, prevIndex: 1 }],
  });
  assert.deepEqual(diffVout.reads, [{ prevTxid: TXID_A, prevIndex: 1 }]);

  // Reject duplicate outpoints within reads.
  assert.throws(
    () =>
      client.call('cancel', {
        ...baseCall,
        reads: [
          { prevTxid: 'dd'.repeat(32), prevIndex: 3 },
          { prevTxid: 'DD'.repeat(32), prevIndex: 3 },
        ],
      }),
    /Duplicate outpoint/,
  );

  // Reject contractInputs.length + reads.length > 256, while allowing exact cap 1 + 255 = 256.
  const reads255 = Array.from({ length: 255 }, (_, i) => ({ prevTxid: 'ee'.repeat(32), prevIndex: i }));
  const atCapIntent = client.call('cancel', { ...baseCall, reads: reads255 });
  assert.equal(atCapIntent.reads.length, 255);
  assert.ok(atCapIntent.maxFeeAtoms > plain.maxFeeAtoms);

  const reads256 = Array.from({ length: 256 }, (_, i) => ({ prevTxid: 'ee'.repeat(32), prevIndex: i }));
  assert.throws(
    () => client.call('cancel', { ...baseCall, reads: reads256 }),
    /exceeds the C06 cap of 256/,
  );

  // Reject malformed reads payloads.
  assert.throws(() => client.call('cancel', { ...baseCall, reads: 'not-an-array' }), /reads must be an array/);
  assert.throws(() => client.call('cancel', { ...baseCall, reads: [{ prevTxid: '1234', prevIndex: 0 }] }), /64-character hex/);
  assert.throws(() => client.call('cancel', { ...baseCall, reads: [{ prevTxid: 'bb'.repeat(32), prevIndex: -1 }] }), /32-bit unsigned/);
  assert.throws(() => client.call('cancel', { ...baseCall, reads: [{ prevTxid: 'bb'.repeat(32), prevIndex: 0x1_0000_0000 }] }), /32-bit unsigned/);
});
