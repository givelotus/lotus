import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileContract,
  verifyArtifactSource,
} from '../dist/generic.js';
import {
  EMPTY_SMT_ROOT,
  buildSmtProof,
  decodePackedStruct,
  decodeSmallMap,
  decodeStateFieldValue,
  decodeUtf8NonFatal,
  encodePackedStruct,
  encodeSmallMap,
  evaluateScript,
  reconstructMerkleMap,
  recoverOutputState,
  smtKeyHash,
  smtLeafHash,
  stateHash,
  vmNumber,
} from '../dist/vm.js';
import { hex, unhex, bytes, concat, uint } from '../dist/compiler.js';

const encoder = new TextEncoder();

function runMethod(artifact, methodName, args) {
  const m = artifact.methods.find((x) => x.name === methodName);
  assert.ok(m, `method ${methodName} not found`);
  return evaluateScript(unhex(m.scriptHex), args);
}

test('1. Edition gating: 2026.2/2026.3 preserve contextual `struct` ident, omit artifact.types, and reject 2026.4 syntax with E0145', () => {
  // Contextual `struct` identifier in 2026.2 & 2026.3 still compiles with zero `types` table.
  const legacySrc = `
    pragma edition "2026.3";
    contract Legacy {
      function check(struct: Int) {
        require(struct > 0);
      }
    }
  `;
  const legacyArt = compileContract(legacySrc, { contract: 'Legacy', bindings: { Legacy: {} } });
  assert.equal(legacyArt.types, undefined);
  verifyArtifactSource(legacyArt);
  const res = runMethod(legacyArt, 'check', [vmNumber(7n)]);
  assert.equal(res.success, true);

  // Gated features on 2026.3 fail with E0145.
  const gatedSnippets = [
    `pragma edition "2026.3"; enum Role { Admin } contract C { function f(r: Role) { require(r == Role.Admin); } }`,
    `pragma edition "2026.3"; struct P { x: Int } contract C { function f(a: Int) { require(a > 0); } }`,
    `pragma edition "2026.3"; contract C { function f(s: String(16)) { require(s == "hi"); } }`,
    `pragma edition "2026.3"; contract C { function f(m: SmallMap<Bytes32, Amount, 4>) { require(m.len() == 0); } }`,
    `pragma edition "2026.3"; contract C { function f(m: MerkleMap<Bytes32, Amount>) { require(m == MerkleMap.empty()); } }`,
  ];
  for (const src of gatedSnippets) {
    assert.throws(
      () => compileContract(src, { contract: 'C', bindings: { C: {} } }),
      /E0145/,
      `expected E0145 for: ${src}`,
    );
  }
});

test('2. String(N) literals, UTF-8 encoding, enum Role.Admin, and artifact.types verification', () => {
  const src = `
    pragma edition "2026.4";

    enum Role {
      Admin,
      Member,
      Guest,
    }

    function is_admin(r: Role): Bool {
      return r == Role.Admin;
    }

    contract Directory {
      function check(role: Role, name: String(32)) {
        require(is_admin(role));
        require(name == "alice\\n🌸");
      }
    }
  `;
  const art = compileContract(src, { contract: 'Directory', bindings: { Directory: {} } });
  assert.equal(art.compiler.edition, '2026.4');
  assert.deepEqual(art.types?.Role, { kind: 'enum', variants: ['Admin', 'Member', 'Guest'] });
  verifyArtifactSource(art);

  // Tampering artifact.types must fail verifyArtifactSource.
  const tampered = structuredClone(art);
  tampered.types.Role.variants.push('Rogue');
  assert.throws(() => verifyArtifactSource(tampered), /artifact does not match its source: types/);

  const ok = runMethod(art, 'check', [vmNumber(0n), encoder.encode('alice\n🌸')]);
  assert.equal(ok.success, true);

  assert.throws(() => runMethod(art, 'check', [vmNumber(1n), encoder.encode('alice\n🌸')]));
  assert.throws(() => runMethod(art, 'check', [vmNumber(0n), encoder.encode('bob')]));
});

test('3. Struct unpacked locals, functional update (..base), packed layout parity, and malformed rejection', () => {
  const src = `
    pragma edition "2026.4";

    enum Role { Admin, Member }

    struct Profile {
      active: Bool,
      name: String(32),
      role: Role,
      balance: Amount,
      bio: Bytes(64),
    }

    function promote(p: Profile, bonus: Int): Profile {
      return Profile { ..p, role: Role.Admin, balance: p.balance + bonus };
    }

    contract Profiles {
      function roundtrip(raw: Bytes(256), expected: Bytes(118)) {
        let p: Profile = Profile.unpack(raw);
        require(p.active);
        require(p.name == "satoshi");
        let p2: Profile = promote(p, 500);
        require(p2.role == Role.Admin);
        require(p2.balance == p.balance + 500);
        require(p2.pack() == expected);
      }
    }
  `;
  const art = compileContract(src, { contract: 'Profiles', bindings: { Profiles: {} } });
  verifyArtifactSource(art);

  // Check artifact.types layout: fixed fields in decl order (active:1B@0, role:1B@1, balance:16B@2 -> fixedSize 18),
  // var fields in decl order (name: String(32), bio: Bytes(64)).
  assert.equal(art.types.Profile.kind, 'struct');
  assert.equal(art.types.Profile.fixedSize, 18);
  assert.equal(art.types.Profile.maxSize, 18 + (2 + 32) + (2 + 64));

  const packedIn = encodePackedStruct('Profile', {
    active: true,
    name: 'satoshi',
    role: 'Member',
    balance: 1000n,
    bio: unhex('deadbeef'),
  }, art.types);

  const packedExpected = encodePackedStruct('Profile', {
    active: true,
    name: 'satoshi',
    role: 'Admin',
    balance: 1500n,
    bio: unhex('deadbeef'),
  }, art.types);

  // Off-chain decode matches
  const decoded = decodePackedStruct('Profile', packedExpected, art.types);
  assert.equal(decoded.active, true);
  assert.equal(decoded.role.variant, 'Admin');
  assert.equal(decoded.balance, 1500n);
  assert.equal(decoded.name.text, 'satoshi');
  assert.equal(decoded.name.validUtf8, true);

  // On-chain VM execution succeeds and matches exact packed bytes!
  const ok = runMethod(art, 'roundtrip', [packedIn, packedExpected]);
  assert.equal(ok.success, true);

  // Malformed packed structs MUST be rejected by VM:
  // (a) Bool >= 2
  const badBool = Uint8Array.from(packedIn);
  badBool[0] = 2;
  assert.throws(() => runMethod(art, 'roundtrip', [badBool, packedExpected]));
  assert.throws(() => decodePackedStruct('Profile', badBool, art.types));

  // (b) enum tag >= K (2 >= 2)
  const badEnum = Uint8Array.from(packedIn);
  badEnum[1] = 2;
  assert.throws(() => runMethod(art, 'roundtrip', [badEnum, packedExpected]));
  assert.throws(() => decodePackedStruct('Profile', badEnum, art.types));

  // (c) trailing garbage byte (SIZE != 0 at end of tail)
  const trailing = new Uint8Array(packedIn.length + 1);
  trailing.set(packedIn, 0);
  trailing[packedIn.length] = 0xaa;
  assert.throws(() => runMethod(art, 'roundtrip', [trailing, packedExpected]));
  assert.throws(() => decodePackedStruct('Profile', trailing, art.types));

  // (d) variable field length > maxSize (name len = 33 > 32)
  const tooLongName = new Uint8Array(18 + 2 + 33 + 2);
  tooLongName.set(packedIn.subarray(0, 18), 0);
  tooLongName[18] = 33;
  tooLongName[19] = 0;
  assert.throws(() => runMethod(art, 'roundtrip', [tooLongName, packedExpected]));
  assert.throws(() => decodePackedStruct('Profile', tooLongName, art.types));
});

test('4. SmallMap<K, V, MAX_N>: O(1) len, set/get/try_get/has/delete, for loops, canonical order, and E0108 / 8192 B caps', () => {
  const src = `
    pragma edition "2026.4";

    contract Ledger {
      function len_only(m: SmallMap<String(16), Int, 4>, expected: Int) {
        require(m.len() == expected);
      }

      function ops(m: SmallMap<String(16), Int, 4>, expectedAfter: SmallMap<String(16), Int, 4>) {
        let m0: SmallMap<String(16), Int, 4> = SmallMap.empty();
        require(m0.len() == 0);
        require(!m0.has("alice"));

        let (ok0, v0) = m0.try_get("alice");
        require(!ok0);
        require(v0 == 0);

        let m1: SmallMap<String(16), Int, 4> = m.set("bob", 250);
        require(m1.has("bob"));
        require(m1.get("bob") == 250);
        let (ok1, v1) = m1.try_get("bob");
        require(ok1);
        require(v1 == 250);

        let m2: SmallMap<String(16), Int, 4> = m1.set("alice", 100);
        let m3: SmallMap<String(16), Int, 4> = m2.set("bob", 300);
        let m4: SmallMap<String(16), Int, 4> = m3.delete("charlie");
        require(m4 == expectedAfter);

        total = 0;
        for (k, v) in m4 {
          total += v;
        }
        require(total == 400);

        keyCount = 0;
        for k in m4.keys() {
          keyCount += 1;
        }
        require(keyCount == 2);
      }
    }
  `;
  const art = compileContract(src, { contract: 'Ledger', bindings: { Ledger: {} } });
  verifyArtifactSource(art);

  // Verify `len_only` uses ZERO ENUMERATE opcodes (O(1) via SLICE).
  const lenMethod = art.methods.find((m) => m.name === 'len_only');
  assert.equal(lenMethod.sourceMap.some((e) => e.op === 'ENUMERATE'), false);

  const initialBlob = encodeSmallMap('SmallMap<String(16), Int, 4>', [
    { key: 'charlie', value: 50n },
  ], art.types);
  const expectedBlob = encodeSmallMap('SmallMap<String(16), Int, 4>', [
    { key: 'alice', value: 100n },
    { key: 'bob', value: 300n },
  ], art.types);

  assert.equal(runMethod(art, 'len_only', [initialBlob, vmNumber(1n)]).success, true);
  assert.equal(runMethod(art, 'ops', [initialBlob, expectedBlob]).success, true);

  // Non-canonical SmallMap (unsorted keys) MUST reject in VM!
  const decodedExp = decodeSmallMap('SmallMap<String(16), Int, 4>', expectedBlob, art.types);
  assert.equal(decodedExp.entries.length, 2);
  // Swap the two entries to create an unsorted blob:
  const k0 = decodedExp.entries[0].rawKey;
  const v0 = decodedExp.entries[0].rawValue;
  const k1 = decodedExp.entries[1].rawKey;
  const v1 = decodedExp.entries[1].rawValue;
  const unsorted = new Uint8Array([
    2,
    k1.length & 0xff, k1.length >> 8, ...k1, ...v1,
    k0.length & 0xff, k0.length >> 8, ...k0, ...v0,
  ]);
  assert.throws(() => runMethod(art, 'ops', [unsorted, expectedBlob]));
  assert.throws(() => decodeSmallMap('SmallMap<String(16), Int, 4>', unsorted, art.types));

  // count > MAX_N rejected even in len_only
  const badCount = Uint8Array.of(5);
  assert.throws(() => runMethod(art, 'len_only', [badCount, vmNumber(5n)]));

  // Compile-time loop-depth cap E0108: SmallMap.has inside 2 nested loops MUST fail, while map.len() succeeds!
  const deepHasSrc = `
    pragma edition "2026.4";
    contract Deep {
      function f(m: SmallMap<Bytes32, Amount, 4>, k: Bytes32) {
        for i in tx.inputs {
          for o in tx.outputs {
            require(m.has(k));
          }
        }
      }
    }
  `;
  assert.throws(
    () => compileContract(deepHasSrc, { contract: 'Deep', bindings: { Deep: {} } }),
    /E0108/,
  );

  const deepLenSrc = `
    pragma edition "2026.4";
    contract DeepLen {
      function f(m: SmallMap<Bytes32, Amount, 4>) {
        for i in tx.inputs {
          for o in tx.outputs {
            require(m.len() <= 4);
          }
        }
      }
    }
  `;
  assert.ok(compileContract(deepLenSrc, { contract: 'DeepLen', bindings: { DeepLen: {} } }));

  // Compile-time worst-case byte size > 8192 B MUST fail with E0707!
  const oversizeMapSrc = `
    pragma edition "2026.4";
    contract Big {
      function f(m: SmallMap<String(200), Bytes(200), 64>) {
        require(m.len() == 0);
      }
    }
  `;
  assert.throws(
    () => compileContract(oversizeMapSrc, { contract: 'Big', bindings: { Big: {} } }),
    /E0707/,
  );
});

test('5. MerkleMap<K, V>: empty, verify, is_absent, insert, update, delete via SMT_ROOT + reconstructMerkleMap', () => {
  const src = `
    pragma edition "2026.4";

    contract Registry {
      function lifecycle(
        k1: Bytes32,
        v1: Amount,
        v2: Amount,
        m1: Bytes32,
        s1: Bytes(1024),
        m2: Bytes32,
        s2: Bytes(1024),
        m3: Bytes32,
        s3: Bytes(1024),
        expectedFinal: MerkleMap<Bytes32, Amount>
      ) {
        let r0: MerkleMap<Bytes32, Amount> = MerkleMap.empty();
        require(r0.is_absent(k1, m1, s1));

        let r1: MerkleMap<Bytes32, Amount> = r0.insert(k1, v1, m1, s1);
        require(r1.verify(k1, v1, m2, s2));

        let r2: MerkleMap<Bytes32, Amount> = r1.update(k1, v1, v2, m2, s2);
        require(r2.verify(k1, v2, m3, s3));

        let r3: MerkleMap<Bytes32, Amount> = r2.delete(k1, v2, m3, s3);
        require(r3 == expectedFinal);
        require(r3 == MerkleMap.empty());
      }
    }
  `;
  const art = compileContract(src, { contract: 'Registry', bindings: { Registry: {} } });
  verifyArtifactSource(art);
  assert.deepEqual(art.types['MerkleMap<Bytes32, Amount>'], {
    kind: 'merkle_map',
    keyType: 'Bytes32',
    valueType: 'Amount',
  });

  const k1 = unhex('11'.repeat(32));
  const v1 = 500n;
  const v2 = 900n;

  const map0 = reconstructMerkleMap([], EMPTY_SMT_ROOT);
  const p0 = map0.getProof(k1);
  assert.equal(p0.present, false);

  const map1 = reconstructMerkleMap([{ key: k1, value: vmNumber(v1, 16) }]);
  const p1 = map1.getProof(k1);
  assert.equal(p1.present, true);

  const map2 = reconstructMerkleMap([{ key: k1, value: vmNumber(v2, 16) }]);
  const p2 = map2.getProof(k1);
  assert.equal(p2.present, true);

  const ok = runMethod(art, 'lifecycle', [
    k1,
    vmNumber(v1),
    vmNumber(v2),
    p0.mask,
    p0.siblings,
    p1.mask,
    p1.siblings,
    p2.mask,
    p2.siblings,
    EMPTY_SMT_ROOT,
  ]);
  assert.equal(ok.success, true);

  // Wrong old value / tampered root must fail
  assert.throws(() =>
    runMethod(art, 'lifecycle', [
      k1,
      vmNumber(v1),
      vmNumber(v2),
      p0.mask,
      p0.siblings,
      p1.mask,
      p1.siblings,
      p2.mask,
      p2.siblings,
      map1.root,
    ]),
  );
});

test('6. SDK state decoding: decodeUtf8NonFatal, decodeStateFieldValue for struct/enum/SmallMap/MerkleMap, reconstructMerkleMap', () => {
  // Invalid UTF-8 bytes must decode non-fatally and preserve exact raw bytes
  const badUtf8 = Uint8Array.of(0xff, 0xfe, 0x41);
  const decodedStr = decodeUtf8NonFatal(badUtf8);
  assert.equal(decodedStr.validUtf8, false);
  assert.deepEqual(decodedStr.raw, badUtf8);
  assert.equal(typeof decodedStr.text, 'string');

  const src = `
    pragma edition "2026.4";
    enum Status { Open, Closed }
    struct Meta { status: Status, label: String(32) }
    state VaultState {
      meta: Meta,
      allowlist: SmallMap<Bytes32, Amount, 4>,
      balances: MerkleMap<Bytes32, Amount>,
    }
    contract Vault {
      function check(m: Meta, a: SmallMap<Bytes32, Amount, 4>, b: MerkleMap<Bytes32, Amount>) {
        require(VaultState.hash(m, a, b) == VaultState.hash(m, a, b));
      }
    }
  `;
  const art = compileContract(src, { contract: 'Vault', bindings: { Vault: {} } });
  verifyArtifactSource(art);

  const packedMeta = encodePackedStruct('Meta', { status: 'Open', label: badUtf8 }, art.types);
  const decMeta = decodeStateFieldValue('Meta', packedMeta, art.types);
  assert.equal(decMeta.status.variant, 'Open');
  assert.equal(decMeta.label.validUtf8, false);
  assert.deepEqual(decMeta.label.raw, badUtf8);

  const kA = unhex('aa'.repeat(32));
  const mapBlob = encodeSmallMap('SmallMap<Bytes32, Amount, 4>', [{ key: kA, value: 42n }], art.types);
  const decMap = decodeStateFieldValue('SmallMap<Bytes32, Amount, 4>', mapBlob, art.types);
  assert.equal(decMap.kind, 'small_map');
  assert.equal(decMap.entries.length, 1);
  assert.equal(decMap.entries[0].value, 42n);

  const mm = reconstructMerkleMap([{ key: kA, value: vmNumber(42n, 16) }]);
  const decRoot = decodeStateFieldValue('MerkleMap<Bytes32, Amount>', mm.root, art.types);
  assert.equal(decRoot.kind, 'merkle_map');
  assert.equal(decRoot.rootHex, mm.rootHex);
  const proof = buildSmtProof([{ keyHash: smtKeyHash(kA), leafHash: smtLeafHash(vmNumber(42n, 16)) }], smtKeyHash(kA));
  assert.equal(proof.rootHex, mm.rootHex);
  assert.throws(() => reconstructMerkleMap([], mm.root), /root mismatch/);
});

test('7. End-to-end recoverOutputState (ENFORCEOUTPUT + STATEHASH) and SmallMap edge aborts (absent get, full set)', () => {
  // SmallMap edge aborts: get(absent) and set when count == MAX_N
  const edgeSrc = `
    pragma edition "2026.4";
    contract EdgeMap {
      function get_key(m: SmallMap<String(16), Int, 2>, k: String(16)) {
        require(m.get(k) >= 0);
      }
      function set_key(m: SmallMap<String(16), Int, 2>, k: String(16), v: Int) {
        let m2: SmallMap<String(16), Int, 2> = m.set(k, v);
        require(m2.len() <= 2);
      }
    }
  `;
  const edgeArt = compileContract(edgeSrc, { contract: 'EdgeMap', bindings: { EdgeMap: {} } });
  const full2 = encodeSmallMap('SmallMap<String(16), Int, 2>', [
    { key: 'a', value: 1n },
    { key: 'b', value: 2n },
  ], edgeArt.types);
  // get("missing") aborts
  assert.throws(() => runMethod(edgeArt, 'get_key', [full2, encoder.encode('missing')]));
  // set("c", 3) aborts when full (count == 2 == MAX_N)
  assert.throws(() => runMethod(edgeArt, 'set_key', [full2, encoder.encode('c'), vmNumber(3n)]));
  // updating existing key "a" when full succeeds!
  assert.equal(runMethod(edgeArt, 'set_key', [full2, encoder.encode('a'), vmNumber(99n)]).success, true);

  // Full recoverOutputState on a real ENFORCEOUTPUT + STATEHASH transaction
  const stateSrc = `
    pragma edition "2026.4";
    enum Tier { Basic, Pro }
    struct Account {
      tier: Tier,
      active: Bool,
      name: String(32),
    }
    state inline AppState {
      acct: Account,
      scores: SmallMap<String(16), Int, 4>,
      tree: MerkleMap<Bytes32, Amount>,
    }
    contract App {
      function commit(
        acct: Account,
        scores: SmallMap<String(16), Int, 4>,
        tree: MerkleMap<Bytes32, Amount>,
        tmpl: Bytes(256)
      ) {
        let root: StateRoot = AppState.hash(acct, scores, tree);
        require(tx.outputs[0].state_root == root);
        require(enforce_output(tmpl, 1000));
      }
    }
  `;
  const appArt = compileContract(stateSrc, { contract: 'App', bindings: { App: {} } });
  verifyArtifactSource(appArt);

  const acctBytes = encodePackedStruct('Account', { tier: 'Pro', active: true, name: 'lotus' }, appArt.types);
  const scoresBytes = encodeSmallMap('SmallMap<String(16), Int, 4>', [{ key: 'alice', value: 77n }], appArt.types);
  const k1 = unhex('22'.repeat(32));
  const mm = reconstructMerkleMap([{ key: k1, value: vmNumber(500n, 16) }]);
  const expectedStateRoot = stateHash([acctBytes, scoresBytes, mm.root]);

  // OutputTemplate wire: flags(1B=0), count(1B=0), mask(2B=0), stackMask(2B=0),
  // stateMode(1B=1 STATE_TEMPLATE), outputMode(1B=1 OUTPUT_TEMPLATE), stateRoot(32B), outputIndex(2B=0)
  const tmpl = concat(
    Uint8Array.of(0, 0, 0, 0, 0, 0, 1, 1),
    expectedStateRoot,
    Uint8Array.of(0, 0),
  );

  const rootBytes = unhex(appArt.policy.root, 32);
  const chainId = unhex('00'.repeat(32));
  const commitMethod = appArt.methods[0];
  const prevCoin = {
    flags: 0,
    value: 1000n,
    branches: [rootBytes],
    paths: [[0]],
  };
  const tx = {
    version: 7,
    lock: 0n,
    inputs: [
      {
        flags: 1,
        prevTxid: unhex('33'.repeat(32)),
        prevIndex: 0,
        sequence: 0,
        pathIndex: 0,
        witnesses: [
          {
            script: unhex(commitMethod.scriptHex),
            siblings: commitMethod.proof.map((p) => unhex(p, 32)),
            arguments: [acctBytes, scoresBytes, mm.root, tmpl],
          },
        ],
      },
    ],
    mints: [],
    outputs: [
      {
        flags: 4,
        value: 1000n,
        stateRoot: expectedStateRoot,
        branches: [rootBytes],
        paths: [[0]],
      },
    ],
  };

  const recovered = recoverOutputState(appArt, tx, chainId, [prevCoin], 0);
  assert.equal(recovered.kind, 'recovered');
  assert.equal(recovered.stateName, 'AppState');
  assert.equal(recovered.fields.acct.tier.variant, 'Pro');
  assert.equal(recovered.fields.acct.active, true);
  assert.equal(recovered.fields.acct.name.text, 'lotus');
  assert.equal(recovered.fields.scores.kind, 'small_map');
  assert.equal(recovered.fields.scores.entries[0].key.text, 'alice');
  assert.equal(recovered.fields.scores.entries[0].value, 77n);
  assert.equal(recovered.fields.tree.kind, 'merkle_map');
  assert.equal(recovered.fields.tree.rootHex, mm.rootHex);
  // Cross-verify recovered root with reconstructMerkleMap
  const verifiedTree = reconstructMerkleMap([{ key: k1, value: vmNumber(500n, 16) }], recovered.fields.tree.root);
  assert.equal(verifiedTree.rootHex, mm.rootHex);
});
