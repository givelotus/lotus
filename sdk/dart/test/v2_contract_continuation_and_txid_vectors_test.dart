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
        expect(
          actual,
          equals(expected),
          reason: testCase['description'] as String?,
        );

        final rawExpectedBacking = testCase['expectedBackingRoots'];
        if (rawExpectedBacking is List<dynamic>) {
          final actualBacking = collectContinuationBackingContractRoots(
            burn: output['burn'] as bool? ?? false,
            branches: branches,
            paths: paths,
            spentContractRoots: spentRoots,
            excludedRoots: excludedRoots,
          ).toList()..sort();
          final expectedBacking =
              rawExpectedBacking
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

    test(
      'inferTokenTransferRulesRoot trusts only wallet-owned or universal rules (B9)',
      () {
        final universal = '77' * 32;
        final owned = '11' * 32;
        final customRules = '22' * 32;
        final baitA = 'aa' * 32;
        final baitB = 'bb' * 32;
        bool ownsRoot(String r) => r.toLowerCase() == owned;

        for (final (value, expected) in [
          (BigInt.zero, null),
          (BigInt.one, customRules),
        ]) {
          expect(
            inferTokenTransferRulesRoot(
              hasToken: true,
              value: value,
              branches: [customRules, owned],
              paths: const [
                [0, 1],
              ],
              ownsRoot: ownsRoot,
              universalStandardTransferRulesRootHex: universal,
            ),
            equals(expected),
            reason: 'a token coin with value $value decided the rules',
          );
        }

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
      },
    );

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
        final expected =
            (testCase['expectedSpentContractRoots'] as List<dynamic>)
                .cast<String>()
                .map((r) => r.toLowerCase())
                .toList()
              ..sort();

        final actual = collectExecutedSpentContractRoots(
          spentInputs,
          excludedRoots: excludedRoots,
        ).toList()..sort();
        expect(
          actual,
          equals(expected),
          reason: testCase['description'] as String?,
        );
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
          final executedRoots = collectExecutedSpentContractRoots([
            spentInputs[i],
          ], excludedRoots: excludedRoots);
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
    final vectors = (data['vectors'] as List<dynamic>)
        .cast<Map<String, dynamic>>();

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
        final tx = V2Transaction.decode(
          Uint8List.fromList(HEX.decode(rawTxHex)),
        );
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

    test(
      'ChronikV2Client.txByRpcId queries node RPC path and verifies wire txid',
      () async {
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
      },
    );

    test('rejects invalid hex lengths', () {
      expect(() => rpcTxidToWireHex('abcd'), throwsArgumentError);
      expect(() => wireTxidToRpcHex('zz' * 32), throwsArgumentError);
      expect(() => wireTxidBytesToRpcHex(Uint8List(31)), throwsArgumentError);
    });
  });

  group('shared plain-English approval display and decimal token vectors (D3)', () {
    final vectorFile = File(
      '../typescript/browser-connect/vectors/contract-approval-display.json',
    );
    final data =
        jsonDecode(vectorFile.readAsStringSync()) as Map<String, dynamic>;
    final tokenFormatCases = (data['tokenFormatCases'] as List<dynamic>)
        .cast<Map<String, dynamic>>();
    final actionCases = (data['actionCases'] as List<dynamic>)
        .cast<Map<String, dynamic>>();

    VerifiedTokenMetadata? parseMeta(Object? raw) {
      if (raw is! Map) return null;
      return VerifiedTokenMetadata(
        name: raw['name'] as String?,
        symbol: raw['symbol'] as String?,
        decimals: raw['decimals'] as int?,
        standard: raw['standard'] as String?,
        isNft: raw['isNft'] as bool? ?? false,
      );
    }

    test('a token is named from the script of its own mint, and a lie gets no '
        'name', () {
      final cases = (data['mintScriptCases'] as List<dynamic>)
          .cast<Map<String, dynamic>>();
      expect(cases, isNotEmpty);
      for (final tc in cases) {
        final meta = verifyCryptographicTokenMetadataBundle(
          tc['bundle'],
        )?.metadata;
        final want = parseMeta(tc['expected']);
        expect(
          (meta?.name, meta?.symbol, meta?.decimals, meta?.isNft),
          (want?.name, want?.symbol, want?.decimals, want?.isNft),
          reason: 'mint script vector "${tc['name']}"',
        );
      }
    });

    test(
      'approval display vector file matches schema and token formatting parity',
      () {
        expect(
          data['schema'],
          equals('lotus-browser-connect-contract-approval-display-vectors/1'),
        );
        expect(tokenFormatCases, isNotEmpty);
        for (final tc in tokenFormatCases) {
          final name = tc['name'] as String;
          final atoms = BigInt.parse(tc['atoms'] as String);
          final tokenId = tc['tokenId'] as String;
          final meta = parseMeta(tc['metadata']);
          final isNftContext = tc['isNftContext'] as bool? ?? false;

          expect(
            formatTokenAmountPlain(
              atoms,
              tokenId,
              metadata: meta,
              isNftContext: isNftContext,
            ),
            equals(tc['expectedPlain']),
            reason: '$name plain amount',
          );
          expect(
            formatSignedTokenDeltaPlain(
              atoms,
              tokenId,
              metadata: meta,
              isNftContext: isNftContext,
            ),
            equals(tc['expectedPositiveDelta']),
            reason: '$name positive delta',
          );
          expect(
            formatSignedTokenDeltaPlain(
              -atoms,
              tokenId,
              metadata: meta,
              isNftContext: isNftContext,
            ),
            equals(tc['expectedNegativeDelta']),
            reason: '$name negative delta',
          );
        }
      },
    );

    test(
      'embedded Dart contract approval templates match shared template manifest byte-for-byte',
      () {
        final tplFile = File(
          '../typescript/browser-connect/vectors/contract-approval-templates.json',
        );
        final tplDoc =
            jsonDecode(tplFile.readAsStringSync()) as Map<String, dynamic>;
        expect(
          tplDoc['schema'],
          equals('lotus-browser-connect-contract-approval-templates/1'),
        );
        final jsonTemplates = (tplDoc['templates'] as List<dynamic>)
            .cast<Map<String, dynamic>>();
        expect(contractApprovalTemplates, hasLength(jsonTemplates.length));
        for (var i = 0; i < jsonTemplates.length; i++) {
          final jt = jsonTemplates[i];
          final dt = contractApprovalTemplates[i];
          expect(dt.id, equals(jt['id']));
          expect(dt.contract, equals(jt['contract']));
          expect(dt.sourceSha256, equals(jt['sourceSha256']));
          final jMethods = (jt['methods'] as List<dynamic>)
              .cast<Map<String, dynamic>>();
          expect(dt.methods, hasLength(jMethods.length));
          for (var j = 0; j < jMethods.length; j++) {
            expect(dt.methods[j].name, equals(jMethods[j]['name']));
            expect(dt.methods[j].scriptHex, equals(jMethods[j]['scriptHex']));
          }
        }
        expect(isNativeCurrencyLookalike('XPI'), isTrue);
        expect(isNativeCurrencyLookalike('XPl'), isTrue);
        expect(isNativeCurrencyLookalike('Lotus'), isTrue);
        expect(isNativeCurrencyLookalike('ХРІ'), isTrue);
        expect(isNativeCurrencyLookalike('ΧΡΙ'), isTrue);
        expect(isNativeCurrencyLookalike('WK'), isFalse);
        expect(
          sanitizeVerifiedTokenMetadata(
            name: 'X',
            symbol: 'XPI\u00a0',
            decimals: 6,
          )?.symbol,
          isNull,
        );
      },
    );

    test(
      'approval display action derivation matches TypeScript vectors byte-for-byte',
      () {
        List<ContractCallOutputSummary> parseOutputs(Object? rawList) {
          if (rawList is! List) return const <ContractCallOutputSummary>[];
          return [
            for (final raw in rawList)
              () {
                final o = raw as Map<String, dynamic>;
                return ContractCallOutputSummary(
                  index: o['index'] as int,
                  value: BigInt.parse(o['value'] as String),
                  tokenId: o['tokenId'] as String?,
                  stateRoot: o['stateRoot'] as String?,
                  branches: (o['branches'] as List<dynamic>).cast<String>(),
                  paths: (o['paths'] as List<dynamic>)
                      .map((p) => (p as List<dynamic>).cast<int>())
                      .toList(),
                  burn: o['burn'] as bool? ?? false,
                );
              }(),
          ];
        }

        expect(actionCases, isNotEmpty);
        for (final tc in actionCases) {
          final name = tc['name'] as String;
          final inp = tc['input'] as Map<String, dynamic>;
          final rawArt = inp['artifact'] as Map<String, dynamic>?;
          final artifact = rawArt == null
              ? null
              : ContractArtifactDescriptor(
                  contract: rawArt['contract'] as String,
                  root: rawArt['root'] as String?,
                  methods: (rawArt['methods'] as List<dynamic>).cast<String>(),
                  methodScripts: Map<String, String>.from(
                    rawArt['methodScripts'] as Map? ?? const <String, String>{},
                  ),
                  bindings: Map<String, Object?>.from(
                    rawArt['bindings'] as Map? ?? const <String, Object?>{},
                  ),
                );
          final executed = [
            for (final w
                in (inp['executedWitnesses'] as List<dynamic>? ?? const []))
              ExecutedContractWitnessDescriptor(
                contract: (w as Map)['contract'] as String,
                methodName: w['methodName'] as String,
                root: w['root'] as String,
                methods: (w['methods'] as List<dynamic>? ?? const [])
                    .cast<String>(),
                methodScripts: Map<String, String>.from(
                  w['methodScripts'] as Map? ?? const <String, String>{},
                ),
                bindings: Map<String, Object?>.from(
                  w['bindings'] as Map? ?? const <String, Object?>{},
                ),
                args: Map<String, Object?>.from(
                  w['args'] as Map? ?? const <String, Object?>{},
                ),
                inputIndex: w['inputIndex'] as int?,
                prevTxid: w['prevTxid'] as String?,
                prevIndex: w['prevIndex'] as int?,
                coinTokenId: w['coinTokenId'] as String?,
                coinValue: w['coinValue'] == null
                    ? null
                    : BigInt.parse(w['coinValue'] as String),
                coinStateRoot: w['coinStateRoot'] as String?,
                coinBranches: (w['coinBranches'] as List<dynamic>? ?? const [])
                    .cast<String>(),
                hasWalletFilledSig: w['hasWalletFilledSig'] as bool? ?? false,
              ),
          ];
          final mints = [
            for (final m in (inp['mintInputs'] as List<dynamic>? ?? const []))
              MintInputDescriptor(
                contract: (m as Map)['contract'] as String,
                methodName: m['methodName'] as String,
                tokenId: m['tokenId'] as String,
              ),
          ];
          final deltas = [
            for (final d in (inp['tokenDeltas'] as List<dynamic>? ?? const []))
              (
                tokenId: (d as Map)['tokenId'] as String,
                deltaAtoms: BigInt.parse(d['deltaAtoms'] as String),
              ),
          ];
          final lockedTokens = [
            for (final t
                in (inp['lockedInContractTokens'] as List<dynamic>? ??
                    const []))
              (
                tokenId: (t as Map)['tokenId'] as String,
                value: BigInt.parse(t['value'] as String),
              ),
          ];
          final rawMetaMap =
              (inp['tokenMetadataById'] as Map<String, dynamic>? ?? const {});
          final metaMap = <String, VerifiedTokenMetadata>{
            for (final entry in rawMetaMap.entries)
              if (parseMeta(entry.value) != null)
                entry.key.toLowerCase(): parseMeta(entry.value)!,
          };

          final summary = deriveContractCallActionSummary(
            contractName: inp['contractName'] as String,
            methodName: inp['methodName'] as String,
            contractRoot: inp['contractRoot'] as String?,
            artifact: artifact,
            executedWitnesses: executed,
            mintInputs: mints,
            mode: inp['mode'] as String? ?? 'cofund',
            xpiDeltaAtoms: BigInt.parse(inp['xpiDeltaAtoms'] as String),
            feeAtoms: BigInt.parse(inp['feeAtoms'] as String),
            contractContinuationAtoms: BigInt.parse(
              inp['contractContinuationAtoms'] as String? ?? '0',
            ),
            tokenDeltas: deltas,
            lockedInContractXpiAtoms: BigInt.parse(
              inp['lockedInContractXpiAtoms'] as String? ?? '0',
            ),
            lockedInContractTokens: lockedTokens,
            txOutputs: parseOutputs(inp['txOutputs']),
            lockedOutputs: parseOutputs(inp['lockedOutputs']),
            walletOwnedRoots:
                (inp['walletOwnedRoots'] as List<dynamic>? ?? const [])
                    .cast<String>(),
            walletOwnedPubKeys:
                (inp['walletOwnedPubKeys'] as List<dynamic>? ?? const [])
                    .cast<String>(),
            thirdPartyNativeOutAtoms: BigInt.parse(
              inp['thirdPartyNativeOutAtoms'] as String? ?? '0',
            ),
            thirdPartyTokenOutCount:
                inp['thirdPartyTokenOutCount'] as int? ?? 0,
            tokenMetadataById: metaMap,
          );

          final ownedRoots =
              (inp['walletOwnedRoots'] as List<dynamic>? ?? const [])
                  .cast<String>();
          final ownedPubKeys =
              (inp['walletOwnedPubKeys'] as List<dynamic>? ?? const [])
                  .cast<String>();
          final terms = deriveContractCallTerms(
            contractRoot: inp['contractRoot'] as String?,
            artifact: artifact,
            executedWitnesses: executed,
            tokenDeltas: deltas,
            xpiDeltaAtoms: BigInt.parse(inp['xpiDeltaAtoms'] as String),
            feeAtoms: BigInt.parse(inp['feeAtoms'] as String),
            lockedInContractXpiAtoms: BigInt.parse(
              inp['lockedInContractXpiAtoms'] as String? ?? '0',
            ),
            lockedInContractTokens: lockedTokens,
            txOutputs: parseOutputs(inp['txOutputs']),
            tokensIn: [
              for (final t in (inp['tokensIn'] as List<dynamic>? ?? const []))
                (
                  tokenId: (t as Map)['tokenId'] as String?,
                  value: BigInt.parse(t['value'] as String),
                ),
            ],
            ownsRoot: ownedRoots.contains,
            ownsPubKey: ownedPubKeys.contains,
            thirdPartyNativeOutAtoms: BigInt.parse(
              inp['thirdPartyNativeOutAtoms'] as String? ?? '0',
            ),
            thirdPartyTokensOut: [
              for (final t
                  in (inp['thirdPartyTokensOut'] as List<dynamic>? ?? const []))
                (
                  tokenId: (t as Map)['tokenId'] as String,
                  value: BigInt.parse(t['value'] as String),
                ),
            ],
            tokenMetadataById: metaMap,
            actionTitle: summary.actionTitle,
          );
          expect(
            [
              for (final t in terms)
                {
                  'label': t.label,
                  'value': t.value,
                  if (t.warning) 'warning': true,
                },
            ],
            equals(tc['expectedTerms']),
            reason: '$name terms',
          );
          expect(
            summary.actionTitle,
            equals(tc['expectedActionTitle']),
            reason: '$name actionTitle',
          );
          expect(
            summary.contractDetailLabel,
            equals(tc['expectedContractDetailLabel']),
            reason: '$name contractDetailLabel',
          );
        }
      },
    );
  });
}
