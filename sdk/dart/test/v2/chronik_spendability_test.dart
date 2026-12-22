import 'package:fixnum/fixnum.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik.dart' show ChronikClient;
import 'package:lotus_dart/chronik_v2.dart';
import 'package:test/test.dart';

List<int> bytes(int value) => List.filled(32, value);

BranchMatch coin(
  int id, {
  bool confirmed = true,
  TxStatus? status,
  TxStatus? spenderStatus,
  bool token = false,
}) => BranchMatch(
  record: LotusOutputRecord(
    txid: bytes(id),
    value: Int64(100 + id),
    flags: token ? 1 : 0,
    hasToken: token,
    tokenId: token ? bytes(7) : null,
    paths: [
      LotusBranchPath(indices: [0]),
    ],
    branches: [bytes(1)],
    creation: confirmed
        ? LotusTxLocation(height: Int64(5), blockId: bytes(10))
        : null,
    expiryHeight: confirmed ? Int64(20) : null,
    txStatus: status,
    unconfirmedSpend: spenderStatus == null
        ? null
        : LotusUnconfirmedSpend(txid: bytes(44), txStatus: spenderStatus),
  ),
);

void main() {
  test(
    'confirmed and first-page pending coins exclude spenders from every page',
    () async {
      const frozen = TxStatus.TX_STATUS_FROZEN;
      const pending = TxStatus.TX_STATUS_UNCONFIRMED;
      const confirmed = TxStatus.TX_STATUS_CONFIRMED;
      var replaced = false;
      final cursors = <String>[];
      final client = ChronikV2Client(
        'http://h',
        client: MockClient((request) async {
          final cursor = BranchQueryRequest.fromBuffer(
            request.bodyBytes,
          ).cursor;
          cursors.add(cursor);
          final first = cursor.isEmpty;
          final page = BranchQueryResponse(
            snapshot: LotusSnapshot(
              tip: bytes(replaced ? 51 : 50),
              height: Int64(12),
            ),
            items: replaced
                ? [coin(2)]
                : first
                ? [coin(2), coin(3, status: confirmed, token: true)]
                : [
                    coin(2, spenderStatus: pending),
                    coin(4, spenderStatus: frozen),
                  ],
            unconfirmedItems: first
                ? replaced
                      ? [coin(8, confirmed: false)]
                      : [
                          coin(5, confirmed: false, status: frozen),
                          coin(6, confirmed: false, spenderStatus: frozen),
                        ]
                : [],
            nextCursor: first && !replaced ? 'next' : '',
          );
          return http.Response.bytes(page.writeToBuffer(), 200);
        }),
      );
      addTearDown(client.close);
      final observed = await client.branchUtxos([bytes(1)]);
      expect(observed.tip, bytes(50));
      expect(observed.confirmedUtxos.map((coin) => coin.txid.first), [2, 3, 4]);
      expect(observed.confirmedUtxos.first.status, confirmed);
      expect(observed.utxos.map((coin) => coin.txid.first), [3, 5]);
      expect(observed.utxos.first.output.isNativeCoin, isFalse);
      final child = observed.unconfirmedUtxos.single;
      expect(child.status, frozen);
      expect(child.height, -1);
      expect(child.blockId, isEmpty);
      expect(child.isCoinbase, isFalse);
      expect(child.expiryHeight, isNull);
      expect(observed.unconfirmedSpentOutpoints, {
        '${'02' * 32}:0',
        '${'04' * 32}:0',
        '${'06' * 32}:0',
      });

      replaced = true;
      final refreshed = await client.branchUtxos([bytes(1)]);
      expect(refreshed.tip, bytes(51));
      expect(refreshed.utxos.map((coin) => coin.txid.first), [2, 8]);
      expect(refreshed.unconfirmedUtxos.single.status, pending);
      expect(refreshed.unconfirmedSpentOutpoints, isEmpty);
      expect(cursors, ['', 'next', '']);
    },
  );

  test('a continuation cannot add pending creations', () async {
    final client = ChronikV2Client(
      'http://h',
      client: MockClient((request) async {
        final first = BranchQueryRequest.fromBuffer(
          request.bodyBytes,
        ).cursor.isEmpty;
        final page = BranchQueryResponse(
          snapshot: LotusSnapshot(tip: bytes(50), height: Int64(12)),
          nextCursor: first ? 'next' : '',
          unconfirmedItems: first ? [] : [coin(5, confirmed: false)],
        );
        return http.Response.bytes(page.writeToBuffer(), 200);
      }),
    );
    addTearDown(client.close);
    await expectLater(client.branchUtxos([bytes(1)]), throwsFormatException);
  });

  test(
    'core transaction and coin status retain freeze and infer older block labels',
    () async {
      final cases = [
        (Tx(), TxStatus.TX_STATUS_UNCONFIRMED),
        (Tx(txStatus: TxStatus.TX_STATUS_FROZEN), TxStatus.TX_STATUS_FROZEN),
        (Tx(block: BlockMetadata(height: 7)), TxStatus.TX_STATUS_CONFIRMED),
      ];
      for (final (wire, expected) in cases) {
        wire.txid = bytes(12);
        final transport = MockClient(
          (request) async => http.Response.bytes(wire.writeToBuffer(), 200),
        );
        final core = ChronikClient('http://h', client: transport);
        final typed = ChronikV2Client('http://h', client: transport);
        expect((await core.tx('0c' * 32)).txStatus, expected);
        expect((await typed.tx(bytes(12))).status, expected);
        transport.close();
      }
      final transport = MockClient(
        (request) async => http.Response.bytes(
          ScriptUtxos(
            utxos: [
              ScriptUtxo(blockHeight: -1, txStatus: TxStatus.TX_STATUS_FROZEN),
              ScriptUtxo(blockHeight: -1),
              ScriptUtxo(blockHeight: 7),
            ],
          ).writeToBuffer(),
          200,
        ),
      );
      addTearDown(transport.close);
      final coins = (await ChronikClient(
        'http://h',
        client: transport,
      ).scriptUtxos('branch', '01' * 32)).utxos;
      expect(coins.map((coin) => coin.txStatus), [
        TxStatus.TX_STATUS_FROZEN,
        TxStatus.TX_STATUS_UNCONFIRMED,
        TxStatus.TX_STATUS_CONFIRMED,
      ]);
    },
  );
}
