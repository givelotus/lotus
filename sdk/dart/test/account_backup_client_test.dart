import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/account_backup_client.dart';
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/opaque_client.dart';
import 'package:test/test.dart';

class _FakeAuthority implements BackupAuthority {
  _FakeAuthority({required this.accountId, required this.sessionId});

  final String accountId;
  String sessionId;
  int credentialEpoch = 1;
  int assertionCalls = 0;
  final List<List<String>> requestedScopes = [];

  @override
  Future<LotusAccountSession> account() async => LotusAccountSession(
    accountId: accountId,
    email: 'member@example.test',
    credentialEpoch: credentialEpoch,
    sessionId: sessionId,
    authenticatedAt: DateTime.utc(2026, 12, 9, 19, 0, 0),
    authMethod: 'strong',
    hasLegacyPassword: false,
  );

  @override
  Future<VaseBackupAssertion> assertion(List<String> scopes) async {
    assertionCalls++;
    requestedScopes.add(scopes);
    return VaseBackupAssertion(
      accountId: accountId,
      sessionId: sessionId,
      credentialEpoch: credentialEpoch,
      token: encodeBase64UrlNoPad(
        Uint8List(32)..fillRange(0, 32, assertionCalls),
      ),
      expiresAt: DateTime.now().add(const Duration(minutes: 5)),
    );
  }
}

void main() {
  const accountId = '10000000-0000-4000-8000-000000000001';
  const credentialId = '10000000-0000-4000-8000-000000000002';
  const sessionId = '10000000-0000-4000-8000-000000000003';
  final chain = WalletChainIdentity(
    profileId: 'lotus-public-testnet-2',
    chainId: 'a' * 64,
    genesis: 'b' * 64,
    checkpoint: 'c' * 64,
  );
  final seed = Uint8List.fromList(List<int>.generate(32, (i) => i + 1));
  final exportKey = Uint8List.fromList(List<int>.generate(64, (i) => i + 9));
  final walletId = deriveAccountWalletId(
    accountId: accountId,
    chain: chain,
    seed: seed,
  );
  final scope = WalletScope(
    accountId: accountId,
    walletId: walletId,
    profileId: chain.profileId,
    chainId: chain.chainId,
    genesis: chain.genesis,
    checkpoint: chain.checkpoint,
  );
  final envelope = createWalletEnvelope(
    scope,
    seed,
    WalletWrapCredential(
      kind: wrapKindOpaque,
      credentialId: credentialId,
      keyEpoch: 1,
      secret: exportKey,
    ),
  );

  test(
    'qualify, put, list, get, and delete with bearer assertion pooling',
    () async {
      final authority = _FakeAuthority(
        accountId: accountId,
        sessionId: sessionId,
      );
      var storedRevision = 0;
      var deleted = false;
      Map<String, dynamic>? storedEnvelope;

      final mockHttp = MockClient((request) async {
        expect(request.headers['authorization'], startsWith('Bearer '));
        expect(request.headers.containsKey('cookie'), isFalse);

        if (request.url.path == '/api/v1/backup-profiles') {
          return http.Response(
            jsonEncode({
              'profiles': [
                {
                  'ProfileID': chain.profileId,
                  'ChainID': chain.chainId,
                  'Genesis': chain.genesis,
                  'Checkpoint': chain.checkpoint,
                },
              ],
            }),
            200,
          );
        }

        if (request.url.path == '/api/v1/backups' && request.method == 'GET') {
          return http.Response(
            jsonEncode({
              'backups': storedRevision == 0
                  ? []
                  : [
                      {
                        'scope': scope.toJson(),
                        'revision': storedRevision,
                        'credentialEpoch': 1,
                        'deleted': deleted,
                      },
                    ],
            }),
            200,
          );
        }

        final recordPath =
            '/api/v1/backups/${chain.profileId}/${scope.walletId}';
        if (request.url.path == recordPath && request.method == 'PUT') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['expectedRevision'], equals(storedRevision));
          expect(body['consent'], isTrue);
          storedRevision++;
          storedEnvelope = body['envelope'] as Map<String, dynamic>;
          deleted = false;
          return http.Response(
            jsonEncode({
              'scope': scope.toJson(),
              'revision': storedRevision,
              'credentialEpoch': 1,
              'deleted': false,
            }),
            200,
          );
        }

        if (request.url.path == recordPath && request.method == 'GET') {
          return http.Response(
            jsonEncode({
              'scope': scope.toJson(),
              'revision': storedRevision,
              'credentialEpoch': 1,
              'deleted': deleted,
              'envelope': storedEnvelope,
            }),
            200,
          );
        }

        if (request.url.path == recordPath && request.method == 'DELETE') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['expectedRevision'], equals(storedRevision));
          expect(body['confirm'], isTrue);
          storedRevision++;
          deleted = true;
          return http.Response(
            jsonEncode({
              'scope': scope.toJson(),
              'revision': storedRevision,
              'credentialEpoch': 1,
              'deleted': true,
            }),
            200,
          );
        }

        return http.Response('Not found', 404);
      });

      final client = AccountBackupClient(
        authority: authority,
        accountId: accountId,
        credentialEpoch: 1,
        chain: chain,
        serverOrigin: 'https://wallet.lotus.net',
        httpClient: mockHttp,
      );

      await client.qualify();
      expect(await client.list(), isEmpty);
      // Both qualify and list reuse the same cached wallet-backup:read assertion!
      expect(authority.assertionCalls, equals(1));

      final written = await client.put(scope, 0, envelope);
      expect(written.revision, equals(1));
      expect(authority.assertionCalls, equals(2));

      final fetched = await client.get(scope);
      expect(fetched.revision, equals(1));
      expect(fetched.envelope, isNotNull);
      expect(
        walletEnvelopeDigest(fetched.envelope!),
        equals(walletEnvelopeDigest(envelope)),
      );

      final removed = await client.delete(scope, 1);
      expect(removed.revision, equals(2));
      expect(removed.deleted, isTrue);

      client.close();
    },
  );

  test(
    'maps 409 conflict to BackupServiceException and clears pool on 401',
    () async {
      final authority = _FakeAuthority(
        accountId: accountId,
        sessionId: sessionId,
      );
      var statusToReturn = 409;
      final mockHttp = MockClient(
        (_) async => http.Response('{}', statusToReturn),
      );

      final client = AccountBackupClient(
        authority: authority,
        accountId: accountId,
        credentialEpoch: 1,
        chain: chain,
        serverOrigin: 'https://wallet.lotus.net',
        httpClient: mockHttp,
      );

      await expectLater(
        client.put(scope, 0, envelope),
        throwsA(
          isA<BackupServiceException>().having(
            (e) => e.statusCode,
            'status',
            409,
          ),
        ),
      );

      statusToReturn = 401;
      await expectLater(
        client.list(),
        throwsA(
          isA<BackupServiceException>().having(
            (e) => e.statusCode,
            'status',
            401,
          ),
        ),
      );
      client.close();
    },
  );
}
