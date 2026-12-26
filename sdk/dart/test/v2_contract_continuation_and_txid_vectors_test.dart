import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  group('shared contract-continuation vectors (F1/F5)', () {
    final vectorFile = File(
      '../typescript/browser-connect/vectors/contract-continuation.json',
    );
    final data =
        jsonDecode(vectorFile.readAsStringSync()) as Map<String, dynamic>;
    final cases = (data['cases'] as List<dynamic>).cast<Map<String, dynamic>>();
    final spentRootCases = (data['spentRootCases'] as List<dynamic>)
        .cast<Map<String, dynamic>>();
    final budgetCases = (data['budgetCases'] as List<dynamic>)
        .cast<Map<String, dynamic>>();

    test('vector file is present and non-empty', () {
      expect(
        data['schema'],
        equals('lotus-browser-connect-contract-continuation-vectors/1'),
      );
      expect(cases, isNotEmpty);
      expect(spentRootCases, hasLength(6));
      expect(budgetCases, isNotEmpty);
    });

    for (final testCase in cases) {
      final name = testCase['name'] as String;
      test('vector: $name', () {
        final output = testCase['output'] as Map<String, dynamic>;
        final branches = (output['branches'] as List<dynamic>).cast<String>();
        final paths = (output['paths'] as List<dynamic>)
            .map((p) => (p as List<dynamic>).cast<int>())
            .toList();
        final spentRoots = (testCase['spentContractRoots'] as List<dynamic>)
            .cast<String>();
        final excludedRoots = (testCase['excludedRoots'] as List<dynamic>)
            .cast<String>();
        final expected = testCase['expectedContinuation'] as bool;

        final actual = isContractContinuationOutput(
          burn: output['burn'] as bool? ?? false,
          branches: branches,
          paths: paths,
          spentContractRoots: spentRoots,
          excludedRoots: excludedRoots,
        );
        expect(actual, equals(expected), reason: testCase['description'] as String?);

        final rawExpectedBacking = testCase['expectedBackingRoots'];
        if (rawExpectedBacking is List<dynamic>) {
          final actualBacking = collectContinuationBackingContractRoots(
            burn: output['burn'] as bool? ?? false,
            branches: branches,
            paths: paths,
            spentContractRoots: spentRoots,
            excludedRoots: excludedRoots,
          ).toList()
            ..sort();
          final expectedBacking = rawExpectedBacking
              .cast<String>()
              .map((r) => r.toLowerCase())
              .toList()
            ..sort();
          expect(
            actualBacking,
            equals(expectedBacking),
            reason: 'backing roots for $name: ${testCase['description']}',
          );
        }
      });
    }

    test('inferTokenTransferRulesRoot trusts only wallet-owned or universal rules (B9)', () {
      final universal = '77' * 32;
      final owned = '11' * 32;
      final customRules = '22' * 32;
      final baitA = 'aa' * 32;
      final baitB = 'bb' * 32;
      bool ownsRoot(String r) => r.toLowerCase() == owned;

      expect(
        inferTokenTransferRulesRoot(
          hasToken: true,
          branches: [customRules, owned],
          paths: const [
            [0, 1],
          ],
          ownsRoot: ownsRoot,
          universalStandardTransferRulesRootHex: universal,
        ),
        equals(customRules),
      );
      expect(
        inferTokenTransferRulesRoot(
          hasToken: true,
          branches: [owned, customRules],
          paths: const [
            [0, 1],
          ],
          ownsRoot: ownsRoot,
          universalStandardTransferRulesRootHex: universal,
        ),
        equals(customRules),
      );
      expect(
        inferTokenTransferRulesRoot(
          hasToken: true,
          branches: [universal, baitA],
          paths: const [
            [0, 1],
          ],
          ownsRoot: ownsRoot,
          universalStandardTransferRulesRootHex: universal,
        ),
        equals(universal),
      );
      expect(
        inferTokenTransferRulesRoot(
          hasToken: true,
          branches: [baitA, baitB],
          paths: const [
            [0, 1],
          ],
          ownsRoot: ownsRoot,
          universalStandardTransferRulesRootHex: universal,
        ),
        isNull,
      );
    });

    for (final testCase in spentRootCases) {
      final name = testCase['name'] as String;
      test('spentRootCase: $name', () {
        final rawInputs = (testCase['spentInputs'] as List<dynamic>)
            .cast<Map<String, dynamic>>();
        final spentInputs = [
          for (final input in rawInputs)
            ExecutedContractSpendInput(
              branches: (input['branches'] as List<dynamic>).cast<String>(),
              spendPath: (input['spendPath'] as List<dynamic>).cast<int>(),
            ),
        ];
        final excludedRoots = (testCase['excludedRoots'] as List<dynamic>)
            .cast<String>();
        final expected = (testCase['expectedSpentContractRoots'] as List<dynamic>)
            .cast<String>()
            .map((r) => r.toLowerCase())
            .toList()
          ..sort();

        final actual = collectExecutedSpentContractRoots(
          spentInputs,
          excludedRoots: excludedRoots,
        ).toList()
          ..sort();
        expect(actual, equals(expected), reason: testCase['description'] as String?);
      });
    }

    for (final testCase in budgetCases) {
      final name = testCase['name'] as String;
      test('budgetCase: $name', () {
        final excludedRoots = (testCase['excludedRoots'] as List<dynamic>)
            .cast<String>();
        final rawInputs = (testCase['spentInputs'] as List<dynamic>)
            .cast<Map<String, dynamic>>();
        final spentInputs = [
          for (final input in rawInputs)
            ExecutedContractSpendInput(
              branches: (input['branches'] as List<dynamic>).cast<String>(),
              spendPath: (input['spendPath'] as List<dynamic>).cast<int>(),
            ),
        ];
        final spentContractRoots = collectExecutedSpentContractRoots(
          spentInputs,
          excludedRoots: excludedRoots,
        );
        final budgetEntries = <ContinuationBudgetEntry>[];
        for (var i = 0; i < rawInputs.length; i++) {
          final executedRoots = collectExecutedSpentContractRoots(
            [spentInputs[i]],
            excludedRoots: excludedRoots,
          );
          final value = BigInt.parse(rawInputs[i]['value'] as String);
          if (executedRoots.isNotEmpty && value > BigInt.zero) {
            budgetEntries.add(
              ContinuationBudgetEntry(
                executedRoots: executedRoots,
                remainingAtoms: value,
              ),
            );
          }
        }
        final rawOutputs = (testCase['outputs'] as List<dynamic>)
            .cast<Map<String, dynamic>>();
        for (var i = 0; i < rawOutputs.length; i++) {
          final out = rawOutputs[i];
          final backingRoots = collectContinuationBackingContractRoots(
            burn: out['burn'] as bool? ?? false,
            branches: (out['branches'] as List<dynamic>).cast<String>(),
            paths: (out['paths'] as List<dynamic>)
                .map((p) => (p as List<dynamic>).cast<int>())
                .toList(),
            spentContractRoots: spentContractRoots,
            excludedRoots: excludedRoots,
          );
          final unbacked = drawContinuationBudget(
            backingRoots: backingRoots,
            outputValue: BigInt.parse(out['value'] as String),
            budgetEntries: budgetEntries,
          );
          expect(
            unbacked,
            equals(BigInt.parse(out['expectedUnbackedAtoms'] as String)),
            reason:
                'budget vector "$name" output[$i]: ${testCase['description']}',
          );
        }
      });
    }
  });

  group('shared txid-byte-order vectors (S3)', () {
    final vectorFile = File(
      '../typescript/browser-connect/vectors/txid-byte-order.json',
    );
    final data =
        jsonDecode(vectorFile.readAsStringSync()) as Map<String, dynamic>;
    final vectors =
        (data['vectors'] as List<dynamic>).cast<Map<String, dynamic>>();

    test('real mined regtest tx matches canonical RPC and wire txid order', () {
      expect(
        data['schema'],
        equals('lotus-browser-connect-txid-byte-order-vectors/1'),
      );
      expect(vectors, isNotEmpty);

      for (final v in vectors) {
        final rawTxHex = v['rawTxHex'] as String;
        final rpcTxid = (v['rpcTxid'] as String).toLowerCase();
        final wireTxid = (v['wireTxid'] as String).toLowerCase();
        final rpcTxhash = (v['rpcTxhash'] as String).toLowerCase();
        final wireTxhash = (v['wireTxhash'] as String).toLowerCase();

        // Decode real mined transaction and verify consensus txid/txhash digests.
        final tx = V2Transaction.decode(Uint8List.fromList(HEX.decode(rawTxHex)));
        final ids = tx.identities(V2Network.regtest.chainId);
        expect(HEX.encode(ids.txid), equals(wireTxid));
        expect(HEX.encode(ids.txhash), equals(wireTxhash));

        // Canonical conversions match node JSON-RPC byte order.
        expect(rpcTxidToWireHex(rpcTxid), equals(wireTxid));
        expect(wireTxidToRpcHex(wireTxid), equals(rpcTxid));
        expect(reverseTxidHex(rpcTxid), equals(wireTxid));
        expect(reverseTxidHex(wireTxid), equals(rpcTxid));
        expect(HEX.encode(rpcTxidToWireBytes(rpcTxid)), equals(wireTxid));
        expect(wireTxidBytesToRpcHex(ids.txid), equals(rpcTxid));
        expect(wireTxidBytesToRpcHex(ids.txhash), equals(rpcTxhash));
        expect(txidToRpcHex(ids.txid), equals(rpcTxid));
        expect(HEX.encode(txidFromRpcHex(rpcTxid)), equals(wireTxid));
        expect(ids.txidRpcHex, equals(rpcTxid));
        expect(ids.txhashRpcHex, equals(rpcTxhash));
        expect(rpcTxidToWireHex(rpcTxhash), equals(wireTxhash));
      }
    });

    test('ChronikV2Client.txByRpcId queries node RPC path and verifies wire txid', () async {
      final v = vectors.first;
      final rpcTxid = (v['rpcTxid'] as String).toLowerCase();
      final wireTxidBytes = Uint8List.fromList(
        HEX.decode(v['wireTxid'] as String),
      );
      String? requestedPath;

      final mockHttp = MockClient((request) async {
        requestedPath = request.url.path;
        final proto = Tx()
          ..txid = wireTxidBytes
          ..version = 7;
        return http.Response.bytes(proto.writeToBuffer(), 200);
      });

      final client = ChronikV2Client(
        'https://chronik.example',
        client: mockHttp,
        nodeHashOrder: LotusNodeHashOrder.reversed,
      );
      final fetched = await client.txByRpcId(rpcTxid);
      expect(requestedPath, equals('/tx/$rpcTxid'));
      expect(HEX.encode(fetched.txid), equals(v['wireTxid']));
      expect(wireTxidBytesToRpcHex(fetched.txid), equals(rpcTxid));
    });

    test('rejects invalid hex lengths', () {
      expect(() => rpcTxidToWireHex('abcd'), throwsArgumentError);
      expect(() => wireTxidToRpcHex('zz' * 32), throwsArgumentError);
      expect(() => wireTxidBytesToRpcHex(Uint8List(31)), throwsArgumentError);
    });
  });
}
