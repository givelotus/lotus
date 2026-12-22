// Read inputs (flags 05) against the node's vector (lotusd
// src/lotus_v2/test_vm.cpp ReadInputVector, branch feat/read-only-inputs).
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList(HEX.decode(s));
String _h(List<int> b) => HEX.encode(b);

const _header3 = '07000000000000000000000003000100';
const _spend =
    '1111111111111111111111111111111111111111111111111111111111111111'
    '00000000ffffffff010001014e0000';
const _read1 =
    '2222222222222222222222222222222222222222222222222222222222222222'
    '01000000ffffffff05';
const _read2 =
    '3333333333333333333333333333333333333333333333333333333333333333'
    '02000000ffffffff05';
const _output =
    '00e80300000000000001'
    '469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100';
const _wire = '$_header3$_spend$_read1$_read2$_output';
const _wireNoReads = '07000000000000000000000001000100$_spend$_output';

void main() {
  final chainId = Uint8List.fromList(List.generate(32, (i) => i));
  final coin = V2Output.decode(
    _hex(
      '00d00700000000000001'
      '469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100',
    ),
  );

  List<String> sighashes(V2Transaction tx) => [
    for (final mode in V2SigMode.values)
      _h(
        v2SignatureMessage(
          tx: tx,
          chainId: chainId,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
          mode: mode,
        ),
      ),
  ];

  void refused(String wire, String reason) {
    expect(
      () => V2Transaction.decode(_hex(wire)),
      throwsA(
        isA<V2FormatException>().having(
          (e) => e.toString(),
          'reason',
          contains(reason),
        ),
      ),
    );
  }

  test('the node vector: wire, identities, ReadsRoot and signatures', () {
    final tx = V2Transaction.decode(_hex(_wire));
    expect(tx.inputs, hasLength(1));
    expect(tx.reads, hasLength(2));
    expect(_h(tx.reads[0].txid), '22' * 32);
    expect(tx.reads[0].index, 1);
    expect(tx.reads[1].index, 2);
    expect(_h(tx.reads[1].encode()), _read2);
    expect(tx.reads[1].encode(), hasLength(readInputBytes));
    expect(_h(tx.encode()), _wire);
    final ids = tx.identities(chainId);
    expect(
      _h(ids.txid),
      '73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7',
    );
    expect(
      _h(ids.txhash),
      '5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc',
    );
    expect(
      _h(ids.readsRoot!),
      '3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d',
    );
    expect(sighashes(tx), [
      '96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18',
      '6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028',
      '9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa',
    ]);
    // Built rather than decoded, the same transaction has the same bytes.
    final built = V2Transaction(
      inputs: tx.inputs,
      reads: [
        LotusReadInput(txid: _hex('22' * 32), index: 1),
        LotusReadInput(txid: _hex('33' * 32), index: 2),
      ],
      outputs: tx.outputs,
    );
    expect(_h(built.encode()), _wire);
  });

  test('without reads the transaction is unchanged', () {
    final withReads = V2Transaction.decode(_hex(_wire));
    final tx = V2Transaction(
      inputs: withReads.inputs,
      outputs: withReads.outputs,
    );
    expect(_h(tx.encode()), _wireNoReads);
    expect(V2Transaction.decode(_hex(_wireNoReads)).reads, isEmpty);
    final ids = tx.identities(chainId);
    expect(
      _h(ids.txid),
      '7fec5dcfaf236d7e0a3d26f6cfdd2c5d441ff59b51a4299d6d0e112be5cfd666',
    );
    expect(ids.readsRoot, isNull);
    expect(sighashes(tx), [
      'd9b061fa60971d9ee3b7b42b275d76d01e01ad518116ae31e12e5656c3e178ee',
      'ceb08021a20f4603065262153c83046888b0b2deefc8fc2f8ccfd59f7f073c94',
      '3fde237981bd371a9067a5869d7c27329cf065d1295bc5463845e74143af2729',
    ]);
  });

  test('a read sequence other than ffffffff is refused', () {
    refused(
      '$_header3$_spend'
          '${_read1.replaceFirst('01000000ffffffff05', '01000000feffffff05')}'
          '$_read2$_output',
      'read input sequence',
    );
  });

  test('an input after a read is refused', () {
    refused('$_header3$_read1$_spend$_read2$_output', 'read input order');
  });

  test('a repeated outpoint across inputs and reads is refused', () {
    refused('$_header3$_spend$_read1$_read1$_output', 'repeated outpoint');
    const spendRead =
        '1111111111111111111111111111111111111111111111111111111111111111'
        '00000000ffffffff05';
    refused('$_header3$_spend$spendRead$_read2$_output', 'repeated outpoint');
  });

  test('reads without a consuming input are refused', () {
    refused(
      '07000000000000000000000002000100$_read1$_read2$_output',
      'transaction counts',
    );
  });

  test('a coinbase with a read is refused', () {
    final coinbase = '${'00' * 32}05000000ffffffff0200';
    refused(
      '07000000000000000000000002000100$coinbase$_read1$_output',
      'coinbase shape',
    );
  });

  test('building refuses a repeated read and too many inputs', () {
    final tx = V2Transaction.decode(_hex(_wire));
    expect(
      () => V2Transaction(
        inputs: tx.inputs,
        reads: [tx.reads[0], tx.reads[0]],
        outputs: tx.outputs,
      ),
      throwsA(isA<V2FormatException>()),
    );
    expect(
      () => V2Transaction(
        inputs: tx.inputs,
        reads: [
          for (var i = 0; i < 256; i++)
            LotusReadInput(txid: _hex('44' * 32), index: i),
        ],
        outputs: tx.outputs,
      ),
      throwsA(isA<V2FormatException>()),
    );
  });
}
