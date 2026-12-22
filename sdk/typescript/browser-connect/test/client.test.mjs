import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BROWSER_CONNECT_AUTH_TAG,
  BROWSER_CONNECT_PROTOCOL,
  BrowserConnectError,
  CAIP2_CHAINS,
  MessagePortTransport,
  NoWalletExtensionError,
  authenticate,
  burn,
  callContract,
  connectWallet,
  createSessionFromTransport,
  formatLotusTokenCaip19,
  getSessionAllowanceStatus,
  isNoWalletExtensionError,
  pay,
  requestSessionAllowance,
  revokeSessionAllowance,
} from '../dist/index.js';

function createMockWalletWindow(handler, origin = 'https://lotus.net') {
  const posted = [];
  const targetWindow = {
    location: { origin },
    postMessage(message, targetOrigin, transfer) {
      posted.push({ message, targetOrigin, transfer });
      const port2 = transfer?.[0];
      if (port2 && handler) {
        handler(message, targetOrigin, port2);
      }
    },
  };
  return { targetWindow, posted };
}

describe('browser-connect/1 client', () => {
  it('completes stealth MessageChannel handshake-init / handshake-ack and supports authenticate + pay', async () => {
    const receivedRequests = [];
    const { targetWindow, posted } = createMockWalletWindow((msg, _origin, port2) => {
      assert.equal(msg.protocol, BROWSER_CONNECT_PROTOCOL);
      assert.equal(msg.type, 'handshake-init');
      port2.onmessage = ({ data }) => {
        if (data?.type === 'connection-closed') return;
        receivedRequests.push(data);
        if (data.method === 'wallet_authenticate') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: data.id,
            result: {
              scheme: BROWSER_CONNECT_AUTH_TAG,
              pubkey: '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
              signature:
                'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f',
              origin: 'https://lotus.net',
              nonce: data.nonce,
              issuedAt: data.issuedAt,
              expiresAt: data.expiresAt,
              action: data.action,
            },
          });
        } else if (data.method === 'wallet_fulfillIntent') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: data.id,
            result: {
              txid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              rawTx: new Uint8Array([1, 2, 3, 4]),
              broadcast: data.broadcast ?? true,
              customerInfo: { name: 'Ada Lovelace', email: 'ada@example.com' },
            },
          });
        }
      };
      port2.start();
      port2.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        supportedChains: [CAIP2_CHAINS.LOTUS_REGTEST],
      });
    });

    const session = await connectWallet({
      targetWindow,
      requestedChains: [CAIP2_CHAINS.LOTUS_REGTEST],
    });

    assert.equal(posted.length, 1);
    assert.equal(posted[0].targetOrigin, 'https://lotus.net');
    assert.equal(session.protocol, BROWSER_CONNECT_PROTOCOL);
    assert.deepEqual(session.metadata.supportedChains, [CAIP2_CHAINS.LOTUS_REGTEST]);
    assert.equal(session.closed, false);

    const auth = await session.authenticate({
      nonce: '0123456789abcdef0123456789abcdef',
      issuedAt: '2026-12-08T00:00:00Z',
      expiresAt: '2026-12-08T00:05:00Z',
      action: 'login',
      statement: 'Sign in to lotus.net',
    });
    assert.equal(auth.scheme, BROWSER_CONNECT_AUTH_TAG);
    assert.equal(auth.origin, 'https://lotus.net');
    assert.equal(auth.action, 'login');

    const receipt = await session.pay({
      caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      to: 'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4m3x8h',
      amount: 1_000_000n,
      memo: 'Order #1001',
      broadcast: false,
      requestedCustomerInfo: { fields: ['name', 'email'], required: ['name'] },
    });
    assert.equal(receipt.txid, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(receipt.broadcast, false);
    assert.ok(receipt.rawTx instanceof Uint8Array);
    assert.equal(receipt.customerInfo?.name, 'Ada Lovelace');

    assert.equal(receivedRequests.length, 2);
    assert.equal(receivedRequests[1].intent.kind, 'payment');
    assert.equal(receivedRequests[1].intent.amountAtoms, 1_000_000n);
    assert.equal(
      receivedRequests[1].intent.recipient,
      'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4m3x8h',
    );

    let closedReason = null;
    session.onClose((reason) => {
      closedReason = reason;
    });
    session.close();
    assert.equal(session.closed, true);
    assert.equal(typeof closedReason, 'string');
  });

  it('supports one-shot authenticate() and pay() helpers and closes the session automatically', async () => {
    let portCount = 0;
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      portCount += 1;
      port2.onmessage = ({ data }) => {
        if (data.method === 'wallet_authenticate') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: data.id,
            result: {
              scheme: BROWSER_CONNECT_AUTH_TAG,
              pubkey: '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
              signature: '00'.repeat(64),
              origin: 'https://lotus.net',
              nonce: data.nonce,
              issuedAt: data.issuedAt,
              expiresAt: data.expiresAt,
              action: data.action,
            },
          });
        } else if (data.method === 'wallet_fulfillIntent') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: data.id,
            result: { txid: 'bb'.repeat(32), broadcast: true },
          });
        }
      };
      port2.start();
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' });
    });

    const auth = await authenticate({
      targetWindow,
      nonce: '0123456789abcdef0123456789abcdef',
    });
    assert.equal(auth.action, 'login');

    const payment = await pay({
      targetWindow,
      caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      to: 'xpi1example',
      amount: '2500000',
    });
    assert.equal(payment.txid, 'bb'.repeat(32));
    assert.equal(portCount, 2);
  });

  it('rejects with NoWalletExtensionError when no wallet replies', async () => {
    const { targetWindow } = createMockWalletWindow(null);
    await assert.rejects(
      () => connectWallet({ targetWindow, timeoutMs: 30 }),
      (err) =>
        err instanceof Error &&
        err instanceof BrowserConnectError &&
        err instanceof NoWalletExtensionError &&
        isNoWalletExtensionError(err) === true &&
        err.code === 'NO_WALLET_EXTENSION' &&
        err.message.includes('handshake-ack') &&
        err.message.includes('Web Vase') &&
        err.message.includes('Mobile QR'),
    );
  });

  it('invokes onNoExtension and seamlessly resolves with fallback session when extension times out', async () => {
    const { targetWindow } = createMockWalletWindow(null);
    const { targetWindow: relayWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start();
      port2.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        walletName: 'Web Vase Relay',
      });
    });
    const fallbackTransport = new MessagePortTransport({ targetWindow: relayWindow });
    let capturedErr = null;

    const session = await connectWallet({
      targetWindow,
      timeoutMs: 30,
      onNoExtension: async (err) => {
        capturedErr = err;
        return createSessionFromTransport(fallbackTransport);
      },
    });

    assert.equal(isNoWalletExtensionError(capturedErr), true);
    assert.equal(session.metadata.walletName, 'Web Vase Relay');
    session.close();
  });

  it('supports relayFallback alias and rethrows NoWalletExtensionError when callback returns void or null', async () => {
    const { targetWindow } = createMockWalletWindow(null);
    let voidCalled = 0;
    await assert.rejects(
      () =>
        connectWallet({
          targetWindow,
          timeoutMs: 30,
          onNoExtension: async (err) => {
            assert.equal(isNoWalletExtensionError(err), true);
            voidCalled += 1;
          },
        }),
      (err) => isNoWalletExtensionError(err) && err.code === 'NO_WALLET_EXTENSION',
    );
    assert.equal(voidCalled, 1);

    let nullCalled = 0;
    await assert.rejects(
      () =>
        connectWallet({
          targetWindow,
          timeoutMs: 30,
          relayFallback: (err) => {
            assert.equal(isNoWalletExtensionError(err), true);
            nullCalled += 1;
            return null;
          },
        }),
      (err) => isNoWalletExtensionError(err) && err.code === 'NO_WALLET_EXTENSION',
    );
    assert.equal(nullCalled, 1);
  });

  it('isNoWalletExtensionError distinguishes extension timeout errors from other errors', () => {
    assert.equal(isNoWalletExtensionError(new NoWalletExtensionError()), true);
    assert.equal(
      isNoWalletExtensionError(new BrowserConnectError('HANDSHAKE_REJECTED', 'rejected')),
      false,
    );
    assert.equal(isNoWalletExtensionError(new Error('generic')), false);
    assert.equal(isNoWalletExtensionError(null), false);
    const crossRealm = Object.assign(new Error('timeout'), {
      name: 'NoWalletExtensionError',
      code: 'NO_WALLET_EXTENSION',
    });
    assert.equal(isNoWalletExtensionError(crossRealm), true);
  });

  it('rejects with HANDSHAKE_REJECTED when wallet returns handshake-error', async () => {
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-error',
        error: 'Extension locked.',
      });
    });

    await assert.rejects(
      () => connectWallet({ targetWindow }),
      (err) =>
        err instanceof BrowserConnectError &&
        err.code === 'HANDSHAKE_REJECTED' &&
        err.message === 'Extension locked.',
    );
  });

  it('propagates wallet errors and connection-closed events to pending requests', async () => {
    let remotePort = null;
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      remotePort = port2;
      port2.onmessage = ({ data }) => {
        if (data.method === 'wallet_fail') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: data.id,
            error: 'User rejected request.',
          });
        }
      };
      port2.start();
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' });
    });

    const session = await connectWallet({ targetWindow });

    await assert.rejects(
      () => session.request({ method: 'wallet_fail' }),
      (err) =>
        err instanceof BrowserConnectError &&
        err.code === 'WALLET_ERROR' &&
        err.message === 'User rejected request.',
    );

    const pendingPromise = session.request({ method: 'wallet_pending' });
    let closeCount = 0;
    session.onClose(() => {
      closeCount += 1;
    });
    remotePort.postMessage({
      protocol: BROWSER_CONNECT_PROTOCOL,
      type: 'connection-closed',
    });

    await assert.rejects(
      () => pendingPromise,
      (err) => err instanceof BrowserConnectError && err.code === 'CONNECTION_CLOSED',
    );
    assert.equal(session.closed, true);
    assert.equal(closeCount, 1);
  });

  it('supports native burn() and LRC-20 token pay() with CAIP-19 asset and commitmentHex', async () => {
    const receivedRequests = [];
    const tokenId = 'ab'.repeat(32);
    const commitmentHex = 'DE9FC7'.padEnd(64, '0');
    const caip19Asset = formatLotusTokenCaip19(CAIP2_CHAINS.LOTUS_REGTEST, tokenId);

    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.onmessage = ({ data }) => {
        if (data?.type === 'connection-closed') return;
        receivedRequests.push(data);
        if (data.method === 'wallet_fulfillIntent') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: data.id,
            result: { txid: 'cc'.repeat(32), broadcast: true },
          });
        }
      };
      port2.start();
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' });
    });

    // 1. One-shot burn with value + commitmentHex
    const burnRes = await burn({
      targetWindow,
      caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      amountAtoms: 1_000_000n,
      commitmentHex,
      memo: 'Provable gallery burn',
    });
    assert.equal(burnRes.txid, 'cc'.repeat(32));
    assert.equal(receivedRequests[0].intent.kind, 'burn');
    assert.equal(receivedRequests[0].intent.amountAtoms, 1_000_000n);
    assert.equal(receivedRequests[0].intent.commitmentHex, commitmentHex.toLowerCase());
    assert.equal(receivedRequests[0].intent.memo, 'Provable gallery burn');

    // 2. Zero-value native commitment-only burn
    await burn({
      targetWindow,
      caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      commitmentHex,
    });
    assert.equal(receivedRequests[1].intent.kind, 'burn');
    assert.equal(receivedRequests[1].intent.amountAtoms, 0n);
    assert.equal(receivedRequests[1].intent.commitmentHex, commitmentHex.toLowerCase());

    // 3. LRC-20 token payment with CAIP-19 asset
    await pay({
      targetWindow,
      caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      recipient: 'xpi1qexample',
      amountAtoms: 10_000_000n,
      asset: caip19Asset,
    });
    assert.equal(receivedRequests[2].intent.kind, 'payment');
    assert.equal(receivedRequests[2].intent.asset, caip19Asset);
    assert.equal(receivedRequests[2].intent.amountAtoms, 10_000_000n);

    // 4. LRC-20 token burn with CAIP-19 asset
    const session = await connectWallet({ targetWindow });
    try {
      await session.burn({
        caip2: CAIP2_CHAINS.LOTUS_REGTEST,
        amount: 500n,
        asset: caip19Asset,
        commitmentHex,
      });
      assert.equal(receivedRequests[3].intent.kind, 'burn');
      assert.equal(receivedRequests[3].intent.asset, caip19Asset);
      assert.equal(receivedRequests[3].intent.amountAtoms, 500n);

      // 5. Rejects invalid burn & asset inputs before sending over port
      assert.throws(
        () => session.burn({ caip2: CAIP2_CHAINS.LOTUS_REGTEST, amountAtoms: 0n }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
      assert.throws(
        () =>
          session.burn({
            caip2: CAIP2_CHAINS.LOTUS_REGTEST,
            amountAtoms: 0n,
            asset: caip19Asset,
            commitmentHex,
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
      assert.throws(
        () =>
          session.burn({
            caip2: CAIP2_CHAINS.LOTUS_REGTEST,
            amountAtoms: 1000n,
            commitmentHex: 'not-hex',
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
      assert.throws(
        () =>
          session.pay({
            caip2: CAIP2_CHAINS.LOTUS_TESTNET,
            recipient: 'txpi1example',
            amountAtoms: 100n,
            asset: caip19Asset, // mainnet CAIP-19 on testnet request -> rejected
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
    } finally {
      session.close();
    }
  });

  it('supports session.callContract() and one-shot callContract() with contractInputs, outputs, and maxFeeAtoms', async () => {
    const receivedRequests = [];
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start?.();
      port2.onmessage = (event) => {
        if (event.data?.type === 'connection-closed') return;
        receivedRequests.push(event.data);
        port2.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: event.data.id,
          result: { txid: 'dd'.repeat(32), broadcast: event.data.broadcast !== false },
        });
      };
      port2.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        walletId: 'vase-web',
        name: 'Vase',
      });
    });

    const mockArtifact = {
      schema: 'lotus/contract-artifact/2',
      target: 'P01-P02-P03-candidate-2026-10-14',
      contract: 'UsdlVault',
      constructor: [],
      bindings: [],
      methods: [{ name: 'mintUsdl', args: [], scriptHex: '60', leaf: '11'.repeat(32), proof: [], root: 'aa'.repeat(32) }],
      policy: { branches: ['aa'.repeat(32)], paths: [[0]], root: 'aa'.repeat(32), treeRecipe: 'sorted-leaves-largest-power-split-v1' },
    };

    const session = await connectWallet({ targetWindow, timeoutMs: 500 });
    try {
      const res = await session.callContract({
        caip2: CAIP2_CHAINS.LOTUS_REGTEST,
        artifact: mockArtifact,
        method: 'mintUsdl',
        args: { signature: null, collateralAtoms: 500_000_000n },
        contractInputs: [
          {
            prevTxid: '11'.repeat(32),
            prevIndex: 0,
            coin: { value: 500_000_000n, branches: ['AA'.repeat(32)], paths: [[0]] },
          },
        ],
        reads: [
          { prevTxid: '22'.repeat(32).toUpperCase(), prevIndex: 3 },
        ],
        outputs: [{ value: 499_999_000n, recipient: 'xpi1qexample' }],
        maxFeeAtoms: 2_000n,
        memo: 'Mint 100 USDL',
      });
      assert.equal(res.txid, 'dd'.repeat(32));
      assert.equal(receivedRequests[0].method, 'wallet_fulfillIntent');
      assert.equal(receivedRequests[0].intent.kind, 'contractCall');
      assert.equal(receivedRequests[0].intent.method, 'mintUsdl');
      assert.equal(receivedRequests[0].intent.args.collateralAtoms, 500_000_000n);
      assert.equal(receivedRequests[0].intent.contractInputs[0].coin.branches[0], 'aa'.repeat(32));
      assert.deepEqual(receivedRequests[0].intent.reads, [{ prevTxid: '22'.repeat(32), prevIndex: 3 }]);
      assert.equal(receivedRequests[0].intent.maxFeeAtoms, 2_000n);

      // Rejects invalid artifact schema and duplicate read outpoints before sending over port
      assert.throws(
        () =>
          session.callContract({
            caip2: CAIP2_CHAINS.LOTUS_REGTEST,
            artifact: { schema: 'lotus/payment-artifact/1', contract: 'Bad', methods: [{}], policy: { root: 'aa'.repeat(32) } },
            method: 'spend',
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
      assert.throws(
        () =>
          session.callContract({
            caip2: CAIP2_CHAINS.LOTUS_REGTEST,
            artifact: mockArtifact,
            method: 'mintUsdl',
            contractInputs: [{ prevTxid: '11'.repeat(32), prevIndex: 0 }],
            reads: [{ prevTxid: '11'.repeat(32), prevIndex: 0 }],
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
    } finally {
      session.close();
    }

    const oneShot = await callContract({
      targetWindow,
      timeoutMs: 500,
      caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      artifact: mockArtifact,
      method: 'mintUsdl',
      outputs: [{ value: 100_000n, branches: ['aa'.repeat(32)] }],
      broadcast: false,
    });
    assert.equal(oneShot.txid, 'dd'.repeat(32));
    assert.equal(oneShot.broadcast, false);
    assert.equal(receivedRequests[1].broadcast, false);
  });

  it('supports session & one-shot scoped session allowance request, status, and revoke helpers', async () => {
    const received = [];
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start?.();
      port2.onmessage = (event) => {
        received.push(event.data);
        if (event.data.method === 'wallet_requestSessionAllowance') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: event.data.id,
            result: {
              active: true,
              origin: 'https://lotus.net',
              spentTotalAtoms: 0n,
              remainingAtoms: event.data.maxTotalAtoms,
              txCount: 0,
              expiresAt: event.data.expiresAt,
            },
          });
        } else if (event.data.method === 'wallet_getSessionAllowanceStatus') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: event.data.id,
            result: {
              active: true,
              origin: 'https://lotus.net',
              spentTotalAtoms: 100_000n,
              remainingAtoms: 900_000n,
              txCount: 1,
            },
          });
        } else if (event.data.method === 'wallet_revokeSessionAllowance') {
          port2.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: event.data.id,
            result: { revoked: true, origin: 'https://lotus.net' },
          });
        }
      };
      port2.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        walletId: 'vase-web',
        name: 'Vase',
      });
    });

    const branchRoot = 'ef'.repeat(32);
    const session = await connectWallet({ targetWindow, timeoutMs: 500 });
    try {
      const granted = await session.requestAllowance({
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        maxPerTxAtoms: 250_000n,
        maxTotalAtoms: 1_000_000n,
        allowedKinds: ['payment', 'burn', 'contractCall'],
        allowedBranchRoots: [branchRoot.toUpperCase()],
        allowedMethods: ['move', 'castle', 'en_passant', 'capture_king'],
        label: 'Flappy-Coin Ranked Session',
      });
      assert.equal(granted.active, true);
      assert.equal(granted.remainingAtoms, 1_000_000n);
      assert.equal(received[0].method, 'wallet_requestSessionAllowance');
      assert.equal(received[0].allowedBranchRoots[0], branchRoot);
      assert.deepEqual(received[0].allowedMethods, ['move', 'castle', 'en_passant', 'capture_king']);

      const status = await session.getAllowanceStatus();
      assert.equal(status.spentTotalAtoms, 100_000n);
      assert.equal(status.txCount, 1);

      const revoked = await session.revokeAllowance();
      assert.equal(revoked.revoked, true);

      // Client-side validation rejects invalid caps, empty kinds, bad branch roots
      assert.throws(
        () =>
          session.requestAllowance({
            maxPerTxAtoms: 0n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['payment'],
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
      assert.throws(
        () =>
          session.requestAllowance({
            maxPerTxAtoms: 2000n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['payment'],
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
    } finally {
      session.close();
    }

    const oneShotGrant = await requestSessionAllowance({
      targetWindow,
      timeoutMs: 500,
      maxPerTxAtoms: '100000',
      maxTotalAtoms: '500000',
      allowedKinds: ['burn'],
    });
    assert.equal(oneShotGrant.active, true);
    const oneShotStatus = await getSessionAllowanceStatus({ targetWindow, timeoutMs: 500 });
    assert.equal(oneShotStatus.txCount, 1);
    const oneShotRevoke = await revokeSessionAllowance({ targetWindow, timeoutMs: 500 });
    assert.equal(oneShotRevoke.revoked, true);
  });

  it('forwards compound sessionAllowance on callContract() and fulfillIntent() and rejects unscoped contractCall allowance', async () => {
    const received = [];
    const branchRoot = 'cd'.repeat(32);
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start?.();
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' });
      port2.onmessage = ({ data }) => {
        received.push(data);
        port2.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: data.id,
          result: {
            txid: 'ee'.repeat(32),
            broadcast: true,
            sessionAllowance: {
              active: true,
              origin: 'https://chess.lotus.net',
              spentTotalAtoms: 0n,
              remainingAtoms: data.sessionAllowance?.maxTotalAtoms ?? 0n,
              txCount: 0,
              expiresAt: data.sessionAllowance?.expiresAt,
            },
          },
        });
      };
    });

    const session = await connectWallet({ targetWindow, timeoutMs: 500 });
    try {
      const result = await session.callContract({
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        artifact: {
          schema: 'lotus/contract-artifact/2',
          contract: 'Chess',
          methods: [{ name: 'open' }],
          policy: { root: branchRoot },
        },
        method: 'open',
        outputs: [{ value: 1_000_000n, branches: [branchRoot] }],
        sessionAllowance: {
          maxPerTxAtoms: '15000',
          maxTotalAtoms: 250_000n,
          allowedKinds: ['contractCall'],
          allowedBranchRoots: [branchRoot.toUpperCase()],
          allowedMethods: ['move', 'castle'],
          label: 'Lotus Chess Match',
        },
      });
      assert.equal(result.txid, 'ee'.repeat(32));
      assert.equal(result.sessionAllowance?.active, true);
      assert.equal(result.sessionAllowance?.remainingAtoms, 250_000n);
      assert.equal(received[0].method, 'wallet_fulfillIntent');
      assert.deepEqual(received[0].sessionAllowance.allowedBranchRoots, [branchRoot]);
      assert.deepEqual(received[0].sessionAllowance.allowedMethods, ['move', 'castle']);
      assert.equal(received[0].sessionAllowance.maxPerTxAtoms, 15_000n);

      // Client-side validation rejects unscoped contractCall sessionAllowance
      assert.throws(
        () =>
          session.fulfillIntent({
            caip2: CAIP2_CHAINS.LOTUS_TESTNET,
            intent: { kind: 'payment', recipient: 'xpi1qqqqqqqqqqqq', amountAtoms: 1000n },
            sessionAllowance: {
              maxPerTxAtoms: 15_000n,
              maxTotalAtoms: 250_000n,
              allowedKinds: ['contractCall'],
              allowedBranchRoots: [branchRoot],
            },
          }),
        (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
      );
    } finally {
      session.close();
    }
  });

  it('notifies the wallet peer with connection-closed when session.close() is called', async () => {
    const controlMessages = [];
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start?.();
      port2.onmessage = ({ data }) => {
        controlMessages.push(data);
      };
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' });
    });

    const session = await connectWallet({ targetWindow });
    session.close();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(
      controlMessages.some(
        (m) => m?.protocol === BROWSER_CONNECT_PROTOCOL && m?.type === 'connection-closed',
      ),
      'session.close() must notify wallet peer with connection-closed so extension tears down background port',
    );
  });
});
