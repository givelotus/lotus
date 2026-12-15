import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList(HEX.decode(s));
String _h(List<int> b) => HEX.encode(b);

void main() {
  test('the active wire limits', () {
    const reset = LotusCommitmentDomain.reset;
    const sixPaths = [
      [0, 1, 2],
      [0, 1, 2, 3],
      [0, 1, 3],
      [0, 2, 3],
      [1, 2],
      [1, 2, 3],
    ];
    const sevenPaths = [
      ...sixPaths,
      [2, 3],
    ];

    V2Output output(
      LotusCommitmentDomain commitments,
      int branchCount,
      List<List<int>> paths,
    ) => V2Output(
      flags: V2OutputFlags.hasToken | V2OutputFlags.hasState,
      value: BigInt.from(10000),
      tokenId: Uint8List(32)..[0] = 1,
      stateRoot: Uint8List(32)..[0] = 2,
      branches: [
        for (var i = 0; i < branchCount; i++)
          branchLeaf([0x51 + i], commitments: commitments),
      ],
      paths: paths,
    );

    Uint8List message(
      LotusCommitmentDomain commitments,
      int branchCount,
      List<List<int>> coinPaths,
      int pathIndex,
    ) {
      final coin = output(commitments, branchCount, coinPaths);
      final tx = V2Transaction(
        inputs: [
          V2Input.spend(
            prevTxid: Uint8List(32)..[0] = 3,
            prevIndex: 0,
            pathIndex: pathIndex,
            witnesses: [
              for (final branch in coinPaths[pathIndex])
                V2Witness(script: [0x51 + branch]),
            ],
          ),
        ],
        outputs: [coin],
      );
      final wire = tx.encode();
      final decoded = V2Transaction.decode(wire);
      expect(decoded.encode(), wire);
      return v2SignatureMessage(
        tx: decoded,
        chainId: Uint8List(32),
        coins: [coin],
        inputIndex: 0,
        witnessIndex: 0,
        commitments: commitments,
      );
    }

    for (final commitments in [reset]) {
      expect(output(commitments, 4, sixPaths).encode(), hasLength(227));
      expect(message(commitments, 4, sixPaths, 1), hasLength(32));
      expect(message(commitments, 4, sixPaths, 5), hasLength(32));
      expect(
        () => output(commitments, 5, sixPaths),
        throwsA(
          isA<V2FormatException>().having(
            (error) => error.reason,
            'reason',
            'output branches',
          ),
        ),
      );
      expect(
        () => output(commitments, 4, sevenPaths),
        throwsA(
          isA<V2FormatException>().having(
            (error) => error.reason,
            'reason',
            'output paths',
          ),
        ),
      );
    }
    final witness = V2Witness(script: [0x51]);
    for (final (path, witnesses) in [
      (6, [witness]),
      (0, List.filled(5, witness)),
    ]) {
      expect(
        () => V2Input.spend(
          prevTxid: Uint8List(32)..[0] = 3,
          prevIndex: 0,
          pathIndex: path,
          witnesses: witnesses,
        ),
        throwsA(isA<V2FormatException>()),
      );
    }
  });

  test('rejects a transaction larger than a block can carry', () {
    expect(
      () => V2Transaction.decode(Uint8List(maxTransactionBytes + 1)),
      throwsA(
        isA<V2FormatException>().having(
          (error) => error.reason,
          'reason',
          'transaction size',
        ),
      ),
    );
  });

  test('decodes an expired claim and its block transaction position', () {
    final input = V2Input.expiredSpend(
      prevTxid: Uint8List.fromList(List.filled(32, 1)),
      prevIndex: 2,
    );
    expect(input.encodeFull(), input.encodeCore());
    expect(input.encodeFull().length, 41);
    expect(input.encodeFull().sublist(36), [255, 255, 255, 255, 4]);
    final raw = V2Transaction(
      inputs: [input],
      outputs: [V2Output.payment(BigInt.from(20000), Uint8List(32))],
    ).encode();
    final length = 139 + raw.length;
    final writer = V2Writer()
      ..raw(Uint8List(54))
      ..u64(BigInt.from(length))
      ..raw(Uint8List(72))
      ..u32(1)
      ..bytes(raw);
    final wire = writer.toBytes();
    final frame = LotusBlock.decode(wire).transactions.single;
    expect(frame.offset, 139);
    expect(frame.length, raw.length);
    expect(frame.transaction.inputs.single.flags, V2InputFlags.expiredSpend);

    wire[139 + 16 + 36] = 0;
    expect(() => LotusBlock.decode(wire), throwsA(isA<V2FormatException>()));
  });

  test(
    'round-trips every shared fee transaction at its block byte position',
    () {
      final fixture =
          jsonDecode(
                File(
                  '../../tools/lotus-v2-reference/vectors/fee_vectors.json',
                ).readAsStringSync(),
              )
              as Map<String, dynamic>;
      expect(fixture['schema'], 'lotus/fee-vectors/11');
      final vectors = (fixture['vectors'] as List).cast<Map<String, dynamic>>();
      final frames = V2Writer()..u32(vectors.length);
      final expected = <({int offset, Uint8List raw})>[];
      const headerLength = 134;
      for (final vector in vectors) {
        final raw = _hex(vector['transaction_hex'] as String);
        final size = vector['size_bytes'] as int;
        expect(raw.length, size);
        final prefixLength = switch (size) {
          < 253 => 1,
          <= 0xffff => 3,
          _ => 5,
        };
        expected.add((
          offset: headerLength + frames.length + prefixLength,
          raw: raw,
        ));
        frames.bytes(raw);
      }
      final wire =
          (V2Writer()
                ..raw(Uint8List(54))
                ..u64(BigInt.from(headerLength + frames.length))
                ..raw(Uint8List(72))
                ..raw(frames.toBytes()))
              .toBytes();
      final block = LotusBlock.decode(wire);
      expect(block.transactions, hasLength(expected.length));
      for (var index = 0; index < expected.length; index++) {
        final frame = block.transactions[index];
        final vector = expected[index];
        expect(frame.offset, vector.offset);
        expect(frame.length, vector.raw.length);
        expect(frame.transaction.encode(), vector.raw);
      }
    },
  );

  test('round-trips the shared historical regtest blocks', () {
    final fixture =
        jsonDecode(
              File(
                '../../tools/lotus-v2-reference/fixtures/regtest_node_blocks.json',
              ).readAsStringSync(),
            )
            as Map<String, dynamic>;
    final blocks = (fixture['blocks'] as List).cast<Map<String, dynamic>>();
    expect(blocks, isNotEmpty);
    // The reference derives the staged regtest ChainID from the network name.
    final chainId = taggedHash('Lotus/chain', ascii.encode('Lotus regtest'));
    for (final entry in blocks) {
      final height = entry['height'] as int;
      final wire = _hex(entry['wire'] as String);
      final expectedTxids = (entry['txids'] as List).cast<String>();
      final block = LotusBlock.decode(wire);
      expect(block.header, hasLength(134), reason: 'block $height header');
      final header = V2Reader(block.header)..take(54);
      expect(
        header.u64(),
        BigInt.from(wire.length),
        reason: 'block $height size',
      );
      expect(header.u64(), BigInt.from(height), reason: 'block $height height');
      expect(
        block.transactions,
        hasLength(expectedTxids.length),
        reason: 'block $height count',
      );

      // This capture predates the delayed-coinbase roots. Preserve its header
      // verbatim and check the transaction framing and identities.
      final rebuilt = V2Writer()
        ..raw(block.header)
        ..u32(block.transactions.length);
      for (final (index, frame) in block.transactions.indexed) {
        final reason = 'block $height transaction $index';
        final raw = frame.transaction.encode();
        expect(frame.length, raw.length, reason: reason);
        rebuilt.compactSize(raw.length);
        expect(frame.offset, rebuilt.length, reason: reason);
        rebuilt.raw(raw);
        final txid = frame.transaction
            .identities(chainId, commitments: LotusCommitmentDomain.reset)
            .txid;
        expect(_h(txid), expectedTxids[index], reason: reason);
      }
      expect(rebuilt.toBytes(), wire, reason: 'block $height wire bytes');
    }
  });

  final d =
      jsonDecode(
            File('test/fixtures/v2/daemon_vectors.json').readAsStringSync(),
          )
          as Map<String, dynamic>;
  final payment = d['payment'] as Map<String, dynamic>;
  final c = d['commitment'] as Map<String, dynamic>;

  group('daemon commitment vectors', () {
    test('branch leaves and node', () {
      expect(_h(branchLeaf([0x51])), c['leaf_51']);
      expect(_h(branchLeaf([0x52])), c['leaf_52']);
      expect(_h(branchLeaf(List.filled(253, 0x51))), c['leaf_253x51']);
      expect(
        _h(branchNode(branchLeaf([0x51]), branchLeaf([0x52]))),
        c['node_51_52'],
      );
    });
    test('leaf domains', () {
      expect(_h(inputCoreLeaf([1])), c['input_core_leaf_01']);
      expect(_h(inputFullLeaf([1])), c['input_full_leaf_01']);
      expect(_h(outputLeaf([1, 2, 3])), c['output_leaf_010203']);
      expect(_h(coinEntryLeaf([])), c['coin_entry_leaf_empty']);
      expect(_h(taggedHash(V2Tag.ownInput, [1])), c['owninput_tag_01']);
      expect(_h(taggedHash(V2Tag.sighash, [1])), c['sighash_tag_01']);
    });
    test('indexed roots at every count 0..5', () {
      final leaves = [
        for (var i = 1; i <= 5; i++) inputCoreLeaf([i]),
      ];
      final expected = (c['indexed_roots_of_input_core_leaves_1_to_n'] as List)
          .cast<String>();
      for (var n = 0; n <= 5; n++) {
        expect(_h(indexedTreeRoot(leaves.sublist(0, n))), expected[n]);
      }
    });
  });

  group('daemon PaymentFixture (test_signing.cpp)', () {
    final chainId = _hex(payment['chain_id']);
    final wire = _hex(payment['wire']);
    late final coin = V2Output.decode(_hex(payment['coin']));

    test('decodes and re-encodes byte for byte', () {
      final tx = V2Transaction.decode(wire);
      expect(tx.inputs.single.witnesses.single.arguments.single.length, 64);
      expect(_h(tx.encode()), payment['wire']);
      expect(_h(coin.encode()), payment['coin']);
    });

    test('TxID and TxHash', () {
      final ids = V2Transaction.decode(wire).identities(chainId);
      expect(_h(ids.txid), payment['txid']);
      expect(ids.txidRpcHex, payment['txid']);
      expect(_h(ids.txhash), payment['txhash']);
    });

    test('CoinsRoot and OwnInputHash', () {
      final tx = V2Transaction.decode(wire);
      expect(_h(coinsRoot(tx, [coin])), payment['coins_root']);
      expect(_h(ownInputHash(tx, [coin], 0)), payment['own_input_hash']);
    });

    test('signature messages for modes 0, 1 and 2', () {
      final tx = V2Transaction.decode(wire);
      final expected = (payment['signing_messages'] as List).cast<String>();
      for (var mode = 0; mode < 3; mode++) {
        final m = v2SignatureMessage(
          tx: tx,
          chainId: chainId,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
          mode: V2SigMode.values[mode],
        );
        expect(_h(m), expected[mode], reason: 'mode $mode');
      }
    });

    test(
      'embedded signature verifies; a wrong ChainID changes the message',
      () {
        final tx = V2Transaction.decode(wire);
        final sig = tx.inputs.single.witnesses.single.arguments.single;
        final pub = _hex(payment['public_key']);
        final m = v2SignatureMessage(
          tx: tx,
          chainId: chainId,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
        );
        expect(verifyV2Signature(sig, m, pub), isTrue);
        final other = Uint8List.fromList(chainId)..[0] ^= 1;
        final m2 = v2SignatureMessage(
          tx: tx,
          chainId: other,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
        );
        expect(verifyV2Signature(sig, m2, pub), isFalse);
      },
    );

    test(
      'building, signing (aux = 0) and serializing reproduces the daemon wire',
      () {
        final pub = _hex(payment['public_key']);
        final script = [0x20, ...pub, 0xbb];
        final tx = V2Transaction(
          inputs: [
            V2Input.spend(
              prevTxid: List.filled(32, 0x11),
              prevIndex: 0,
              witnesses: [V2Witness(script: script)],
            ),
          ],
          outputs: [V2Output.payment(BigInt.from(1000), branchLeaf(script))],
        );
        final m = v2SignatureMessage(
          tx: tx,
          chainId: chainId,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
        );
        final sig = signV2Message(
          m,
          _hex(payment['secret_key']),
          auxRand: Uint8List(32),
        );
        tx.inputs[0].witnesses[0].arguments.add(sig);
        expect(_h(tx.encode()), payment['wire']);
      },
    );

    test('witness arguments change TxHash but not TxID', () {
      final tx = V2Transaction.decode(wire);
      final ids = tx.identities(chainId);
      tx.inputs.single.witnesses.single.arguments[0] = Uint8List.fromList([
        0x78,
      ]);
      final ids2 = tx.identities(chainId);
      expect(ids2.txid, ids.txid);
      expect(ids2.txhash, isNot(ids.txhash));
    });
  });

  test('daemon FixedPayment (OP_TRUE) input core', () {
    final v = d['op_true_payment'] as Map<String, dynamic>;
    final tx = V2Transaction.decode(_hex(v['wire']));
    expect(_h(tx.encode()), v['wire']);
    expect(_h(tx.inputs.single.encodeCore()), v['input_core']);
  });

  test('decoder rejects trailing bytes, bad version and unknown flags', () {
    final wire = _hex(payment['wire']);
    expect(
      () => V2Transaction.decode(Uint8List.fromList([...wire, 0])),
      throwsA(isA<V2FormatException>()),
    );
    expect(
      () => V2Transaction.decode(Uint8List.fromList([2, ...wire.sublist(1)])),
      throwsA(isA<V2FormatException>()),
    );
    final badFlags = Uint8List.fromList(wire)..[16 + 32 + 8] = 4;
    expect(
      () => V2Transaction.decode(badFlags),
      throwsA(isA<V2FormatException>()),
    );
  });

  group('node output rules (test_output.cpp, tx_check.cpp)', () {
    // Byte vectors from src/lotus_v2/test_output.cpp StateRoot().
    final native = _hex(
      '00e80300000000000001a88cef369f758aec3e594eaa4e'
      '8d08c9f12ef3f11bea972ec53a416a148f0605010100',
    );
    final burn = _hex(
      '02f40100000000000001a88cef369f758aec3e594eaa4e8d'
      '08c9f12ef3f11bea972ec53a416a148f060500',
    );
    final root = Uint8List(32)
      ..[0] = 0x5a
      ..[31] = 0x01;
    final token = Uint8List(32)..[0] = 1;
    Uint8List withFlags(Uint8List bytes, int flags, List<List<int>> fields) =>
        Uint8List.fromList([
          flags,
          ...bytes.sublist(1, 9),
          for (final f in fields) ...f,
          ...bytes.sublist(9),
        ]);

    test('accepts a stateful output with a non-zero root', () {
      final stateful = withFlags(native, 4, [root]);
      expect(V2Output.decode(stateful).stateRoot, root);
      expect(
        V2Output.decode(withFlags(native, 5, [token, root])).encode(),
        withFlags(native, 5, [token, root]),
      );
    });

    test('rejects a zero state root', () {
      expect(
        () => V2Output.decode(withFlags(native, 4, [Uint8List(32)])),
        throwsA(isA<V2FormatException>()),
      );
    });

    test('rejects a burn that carries state (flags 0x06 and 0x07)', () {
      expect(
        () => V2Output.decode(withFlags(burn, 6, [root])),
        throwsA(isA<V2FormatException>()),
      );
      expect(
        () => V2Output.decode(withFlags(burn, 7, [token, root])),
        throwsA(isA<V2FormatException>()),
      );
    });

    test('the largest output the limits allow is 227 bytes', () {
      final largest = V2Output(
        flags: V2OutputFlags.hasToken | V2OutputFlags.hasState,
        value: (BigInt.one << 64) - BigInt.one,
        tokenId: token,
        stateRoot: Uint8List(32)..[31] = 9,
        branches: [for (var i = 0; i < 4; i++) Uint8List(32)..[0] = i],
        paths: const [
          [0, 1],
          [0, 1, 2],
          [0, 1, 2, 3],
          [0, 1, 3],
          [0, 2, 3],
          [1, 2, 3],
        ],
      );
      expect(largest.encode().length, 227);
    });

    V2Transaction spend(List<V2Output> outputs) => V2Transaction(
      inputs: [
        V2Input.spend(
          prevTxid: Uint8List(32)..[0] = 3,
          prevIndex: 0,
          pathIndex: 0,
          witnesses: [
            V2Witness(script: [0x51]),
          ],
        ),
      ],
      outputs: outputs,
    );
    final maxMoney = BigInt.one << 62;
    final branch = Uint8List(32)..[0] = 1;

    test('a transaction needs an output', () {
      expect(() => spend([]), throwsA(isA<V2FormatException>()));
    });

    test('every output value is at most 2^62 (bad-txns-vout-toolarge)', () {
      expect(spend([V2Output.payment(maxMoney, branch)]).outputs, hasLength(1));
      expect(
        () => spend([V2Output.payment(maxMoney + BigInt.one, branch)]),
        throwsA(isA<V2FormatException>()),
      );
      final tokenOutput = V2Output(
        flags: V2OutputFlags.hasToken,
        value: maxMoney + BigInt.one,
        tokenId: token,
        branches: [branch],
        paths: const [
          [0],
        ],
      );
      expect(() => spend([tokenOutput]), throwsA(isA<V2FormatException>()));
    });

    test(
      'native outputs total at most 2^62 (bad-txns-txouttotal-toolarge)',
      () {
        expect(
          () => spend([
            V2Output.payment(maxMoney, branch),
            V2Output.payment(BigInt.one, branch),
          ]),
          throwsA(isA<V2FormatException>()),
        );
      },
    );
  });

  test('a keyhash payment output is 45 bytes', () {
    final out = V2Output.payment(BigInt.from(1000), Uint8List(32));
    expect(out.encode().length, 45);
    expect(V2Output.decode(out.encode()).branches.single, Uint8List(32));
  });

  test('staged RPC txid hex preserves digest byte order', () {
    final wire = Uint8List.fromList(List.generate(32, (i) => i));
    final rpcHex = _h(wire);
    expect(txidToRpcHex(wire), rpcHex);
    expect(txidFromRpcHex(rpcHex), wire);
  });
}
