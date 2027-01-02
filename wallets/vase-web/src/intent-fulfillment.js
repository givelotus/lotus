import {
  WalletConnectError,
  declinedError,
  errorResponse,
  isOriginAttestation,
  normalizeOrigin,
  originDomain,
  parseLotusTokenAsset,
  sanitizeVerifiedTokenMetadata,
  successResponse,
  validateCustomerInfo,
  validateFulfillIntentRequest,
  validateGetFundingOutpointRequest,
  validateSessionAllowanceControlRequest,
  validateSessionAllowancePayload,
  validateSessionAllowanceRequest,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect/wallet';
import { prepareVerifiedContractCall } from './contract-call.js';
import { defaultCouponDropStore } from './coupon-drops.js';
import {
  assertUnverifiedRelayedAllowanceAllowed,
  defaultSessionAllowanceStore,
  resolveSessionAllowanceCaps,
} from './session-allowance.js';
import {
  assertWalletMatchesNetwork,
  getNetworkBadge,
  inferNetworkFromWallet,
  resolveRequestedNetwork,
} from './network-routing.js';

function extractRequestId(request) {
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
    ? request.id
    : '';
}

function toProtocolError(error) {
  if (error instanceof WalletConnectError) return error;
  if (error?.name === 'NativeTransactionSubmissionError') {
    return new WalletConnectError(
      'disconnected',
      'The network did not answer. The transaction may already be sent, or may still be sent. Look at your balance in Vase before you try again: if the money left it, the transaction was sent.',
    );
  }
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : 'Could not fulfill wallet intent.';
  return new WalletConnectError('invalid_request', message);
}

/**
 * Handle a `browser-connect/1` `wallet_fulfillIntent` request for standardized
 * `payment` (native XPI or native LRC-20 token via CAIP-19 / tokenId),
 * `burn` (`IS_BURN` native XPI or token burn with optional 32-byte commitmentHex),
 * and `contractCall` (compiled Lotus smart-contract invocation with local
 * `prepareContractCall()` + `walletChecks` verification).
 */
export async function handleFulfillIntentRequest(
  request,
  { verifiedOrigin, originAttestation, dappPub, sasCode, signal } = {},
  {
    walletName = 'Vase',
    expectedCaip2,
    networkProfiles,
    resolveNetwork,
    getWallet,
    getOriginSigner,
    approve,
    allowanceStore = defaultSessionAllowanceStore,
    couponStore = defaultCouponDropStore,
    assertLive,
    onSending,
    now = () => Date.now(),
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, declinedError(request, walletName), walletName);
    }

    const validated = validateFulfillIntentRequest(request, now());
    const rawIntentChainId =
      typeof request?.intent?.chainId === 'string' ? request.intent.chainId.trim() : undefined;
    if (rawIntentChainId !== undefined && !/^[0-9a-f]{64}$/i.test(rawIntentChainId)) {
      return errorResponse(
        validated.id,
        new WalletConnectError('invalid_request', 'Invalid intent.chainId format.'),
        walletName,
      );
    }

    let resolvedNetwork = null;
    const routingInput = {
      caip2: validated.caip2,
      ...(rawIntentChainId !== undefined ? { chainId: rawIntentChainId } : {}),
      ...(typeof validated.intent?.recipient === 'string' ? { address: validated.intent.recipient } : {}),
      ...(validated.sessionAllowance ? { sessionAllowance: validated.sessionAllowance } : {}),
    };
    if (typeof resolveNetwork === 'function') {
      resolvedNetwork = await resolveNetwork(routingInput);
      if (!resolvedNetwork) {
        return errorResponse(
          validated.id,
          new WalletConnectError('invalid_request', `Unsupported network: ${validated.caip2}.`),
          walletName,
        );
      }
    } else if (networkProfiles) {
      resolvedNetwork = resolveRequestedNetwork(routingInput, networkProfiles);
      if (!resolvedNetwork) {
        return errorResponse(
          validated.id,
          new WalletConnectError('invalid_request', `Unsupported network: ${validated.caip2}.`),
          walletName,
        );
      }
    } else if (expectedCaip2 && validated.caip2 !== expectedCaip2) {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'invalid_request',
          `Unsupported network ${validated.caip2}; active wallet network is ${expectedCaip2}.`,
        ),
        walletName,
      );
    }

    const { intent } = validated;
    const validAttestation = isOriginAttestation(originAttestation) ? originAttestation : null;
    const isUnverifiedRelayed = validAttestation?.kind === 'unverified-relayed';
    const effectiveOrigin =
      validAttestation?.kind === 'browser-attested' || validAttestation?.kind === 'domain-attested'
        ? validAttestation.origin
        : verifiedOrigin;
    const compoundAllowance = validated.sessionAllowance;
    if (compoundAllowance && isUnverifiedRelayed) {
      assertUnverifiedRelayedAllowanceAllowed(
        compoundAllowance.allowedKinds,
        compoundAllowance.allowedBranchRoots,
      );
    }
    const allowanceOrigin =
      compoundAllowance && !isUnverifiedRelayed
        ? normalizeOrigin(effectiveOrigin)
        : isUnverifiedRelayed
          ? validAttestation.claimedOrigin || `relay:${validAttestation.sessionId.slice(0, 12)}`
          : undefined;
    if (intent.kind !== 'payment' && intent.kind !== 'burn' && intent.kind !== 'contractCall') {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'unsupported_method',
          `Unsupported intent kind: ${String(intent.kind ?? 'unknown')}`,
        ),
        walletName,
      );
    }

    const tokenAsset =
      intent.kind !== 'contractCall' && intent.asset !== undefined
        ? parseLotusTokenAsset(intent.asset, validated.caip2)
        : undefined;

    await assertLive?.();
    const wallet = await getWallet?.({
      caip2: validated.caip2,
      ...(rawIntentChainId ? { chainId: rawIntentChainId.toLowerCase() } : {}),
      ...(resolvedNetwork ? { network: resolvedNetwork.networkId, resolvedNetwork } : {}),
    });
    if (!wallet) {
      return errorResponse(
        validated.id,
        new WalletConnectError('wallet_locked'),
        walletName,
      );
    }

    if (resolvedNetwork) {
      assertWalletMatchesNetwork(wallet, resolvedNetwork);
    } else {
      const walletCaip2 = wallet.caip2 ?? wallet.chain?.caip2 ?? null;
      if (walletCaip2 && walletCaip2 !== validated.caip2) {
        return errorResponse(
          validated.id,
          new WalletConnectError(
            'invalid_request',
            `Refusing to cross-sign: wallet CAIP-2 "${walletCaip2}" does not match "${validated.caip2}".`,
          ),
          walletName,
        );
      }
      if (
        rawIntentChainId &&
        typeof wallet.chainId === 'string' &&
        /^[0-9a-f]{64}$/i.test(wallet.chainId) &&
        wallet.chainId.toLowerCase() !== rawIntentChainId.toLowerCase()
      ) {
        return errorResponse(
          validated.id,
          new WalletConnectError(
            'invalid_request',
            'Refusing to cross-sign: intent.chainId does not match wallet chainId.',
          ),
          walletName,
        );
      }
    }

    const effectiveNetwork = resolvedNetwork?.networkId ?? inferNetworkFromWallet(wallet) ?? null;
    const networkBadge =
      resolvedNetwork?.badge ??
      getNetworkBadge(effectiveNetwork ?? validated.caip2, networkProfiles) ??
      null;

    let plan;
    let preparedContractCall;
    if (intent.kind === 'payment') {
      plan = tokenAsset
        ? await wallet.planTokenSend({
            recipient: { raw: intent.recipient },
            value: intent.amountAtoms,
            tokenId: tokenAsset.tokenId,
          })
        : await wallet.planSend({
            recipient: { raw: intent.recipient },
            value: intent.amountAtoms,
          });
    } else if (intent.kind === 'burn') {
      plan = await wallet.planBurn({
        amountAtoms: intent.amountAtoms,
        ...(tokenAsset ? { tokenId: tokenAsset.tokenId } : {}),
        ...(intent.commitmentHex ? { commitmentHex: intent.commitmentHex } : {}),
      });
    } else {
      const contractOrigin = isUnverifiedRelayed ? undefined : effectiveOrigin;
      if (contractOrigin && typeof wallet.watchOriginIdentity === 'function') {
        await wallet.watchOriginIdentity(contractOrigin);
      }
      const originSigner =
        contractOrigin && typeof getOriginSigner === 'function'
          ? await getOriginSigner(contractOrigin)
          : undefined;
      preparedContractCall = await prepareVerifiedContractCall({
        intent,
        caip2: validated.caip2,
        wallet,
        originSigner,
        requestingOrigin: contractOrigin,
      });
    }

    await assertLive?.();
    const domain = verifiedOrigin ? originDomain(verifiedOrigin) : '';

    // Evaluate scoped session allowance (fail-closed): only auto-approves silently
    // when ALL security invariants hold and no compound sessionAllowance grant is
    // requested; otherwise falls back to interactive approval.
    // Serialized behind the store's single-writer async spend mutex to prevent
    // concurrent TOCTOU overspends on wake.
    let allowanceReservation = null;
    if (allowanceStore && (effectiveOrigin || isUnverifiedRelayed) && !compoundAllowance) {
      let netOutflowAtoms = 0n;
      let maxFeeAtoms = 0n;
      let hasTokenOutflow = false;
      let branchRoots = [];
      let methodName;
      let walletChecksPassed = true;

      if (intent.kind === 'payment' || intent.kind === 'burn') {
        hasTokenOutflow = Boolean(tokenAsset);
        netOutflowAtoms = tokenAsset ? 0n : intent.amountAtoms;
        maxFeeAtoms = plan.fee;
      } else {
        const s = preparedContractCall.summary;
        const hasNegativeTokenDelta = Array.isArray(s.tokenDeltas) && s.tokenDeltas.some((t) => t.deltaAtoms < 0n);
        const hasThirdPartyTokenOut =
          s.thirdPartyTokenOut &&
          Object.values(s.thirdPartyTokenOut).some((v) => typeof v === 'bigint' && v > 0n);
        const hasTokenOutput = Array.isArray(intent.outputs) && intent.outputs.some((o) => Boolean(o.asset || o.tokenId));
        // The site can still send these to anybody, so they count like a payment.
        const notFixed = s.notFixedBySignature ?? [];
        hasTokenOutflow =
          hasNegativeTokenDelta || hasThirdPartyTokenOut || hasTokenOutput || notFixed.some((c) => c.tokenId);
        maxFeeAtoms = s.maxFeeAtoms;
        let walletNetOutflow;
        if (s.mode === 'fund' || s.mode === 'cofund') {
          const grossOut = s.xpiDeltaAtoms < 0n ? -s.xpiDeltaAtoms : 0n;
          walletNetOutflow = grossOut > s.feeAtoms ? grossOut - s.feeAtoms : 0n;
        } else {
          walletNetOutflow = s.xpiDeltaAtoms < 0n ? -s.xpiDeltaAtoms : 0n;
        }
        const thirdPartyNativeOut =
          typeof s.thirdPartyNativeOutAtoms === 'bigint' ? s.thirdPartyNativeOutAtoms : 0n;
        netOutflowAtoms = thirdPartyNativeOut > walletNetOutflow ? thirdPartyNativeOut : walletNetOutflow;
        for (const { tokenId, value } of notFixed) if (!tokenId) netOutflowAtoms += value;
        const roots = new Set([s.contractRoot.toLowerCase()]);
        for (const root of s.branchRoots ?? []) {
          if (typeof root === 'string' && root) roots.add(root.toLowerCase());
        }
        branchRoots = [...roots];
        const invokedMethods = Array.isArray(s.methods) && s.methods.length > 0 ? s.methods : [s.methodName];
        methodName = invokedMethods.length === 1 ? invokedMethods[0] : undefined;
        walletChecksPassed = s.walletChecks.passed === s.walletChecks.total && s.vmVerified !== false;
      }

      const checkParams = {
        origin: effectiveOrigin,
        ...(validAttestation ? { attestation: validAttestation } : {}),
        ...(dappPub ? { dappPub } : {}),
        caip2: validated.caip2,
        kind: intent.kind,
        netOutflowAtoms,
        maxFeeAtoms,
        branchRoots,
        methodName,
        walletChecksPassed,
        hasTokenOutflow,
        hasRequestedCustomerInfo: Boolean(validated.requestedCustomerInfo),
        currentNow: now(),
      };
      let check;
      if (typeof allowanceStore.checkAndConsumeAllowanceAsync === 'function') {
        check = await allowanceStore.checkAndConsumeAllowanceAsync(checkParams);
      } else {
        await allowanceStore.ready?.();
        check = allowanceStore.checkAndConsumeAllowance(checkParams);
        if (check.allowed) {
          await allowanceStore.flush?.();
        }
      }
      if (check.allowed) {
        allowanceReservation = check;
      }
    }

    let customerInfo;
    let effectiveCompoundAllowance = null;
    let redeemedCouponTokenId;
    const matchingCoupons =
      intent.kind === 'payment' && verifiedOrigin && couponStore
        ? couponStore.findMatchingCoupons({
            origin: verifiedOrigin,
            acceptedCouponTokenIds: intent.acceptedCouponTokenIds,
            now: now(),
          })
        : [];
    if (!allowanceReservation) {
      let paymentTokenMetadata;
      if (tokenAsset && typeof wallet.resolveTokenMetadata === 'function') {
        try {
          const resolved = await wallet.resolveTokenMetadata(tokenAsset.tokenId);
          paymentTokenMetadata = sanitizeVerifiedTokenMetadata(resolved) ?? undefined;
        } catch {
          paymentTokenMetadata = undefined;
        }
      }
      const sessionAllowancePreview = compoundAllowance
        ? {
            origin: allowanceOrigin,
            ...(compoundAllowance.caip2 ? { caip2: compoundAllowance.caip2 } : {}),
            maxPerTxAtoms: compoundAllowance.maxPerTxAtoms,
            maxTotalAtoms: compoundAllowance.maxTotalAtoms,
            allowedKinds: compoundAllowance.allowedKinds,
            ...(compoundAllowance.allowedBranchRoots
              ? { allowedBranchRoots: compoundAllowance.allowedBranchRoots }
              : {}),
            ...(compoundAllowance.allowedMethods
              ? { allowedMethods: compoundAllowance.allowedMethods }
              : {}),
            expiresAt: compoundAllowance.expiresAt,
            ...(compoundAllowance.label ? { label: compoundAllowance.label } : {}),
          }
        : undefined;
      const approvalPayload =
        intent.kind === 'contractCall'
          ? {
              kind: 'contractCall',
              origin: effectiveOrigin ?? '',
              domain,
              ...(validAttestation ? { originAttestation: validAttestation } : {}),
              ...(sasCode ? { sasCode } : {}),
              caip2: validated.caip2,
              ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
              ...(networkBadge ? { networkBadge } : {}),
              amountAtoms:
                preparedContractCall.summary.xpiDeltaAtoms < 0n
                  ? -preparedContractCall.summary.xpiDeltaAtoms
                  : preparedContractCall.summary.xpiDeltaAtoms,
              feeAtoms: preparedContractCall.summary.feeAtoms,
              broadcast: validated.broadcast,
              contractCall: preparedContractCall.summary,
              ...(intent.memo ? { memo: intent.memo } : {}),
              ...(intent.orderId ? { orderId: intent.orderId } : {}),
              ...(validated.requestedCustomerInfo
                ? { requestedCustomerInfo: validated.requestedCustomerInfo }
                : {}),
              ...(sessionAllowancePreview
                ? {
                    sessionAllowancePreview,
                    sessionAllowance: sessionAllowancePreview,
                  }
                : {}),
            }
          : {
              kind: intent.kind,
              origin: effectiveOrigin ?? '',
              domain,
              ...(validAttestation ? { originAttestation: validAttestation } : {}),
              ...(sasCode ? { sasCode } : {}),
              caip2: validated.caip2,
              ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
              ...(networkBadge ? { networkBadge } : {}),
              amountAtoms: intent.amountAtoms,
              feeAtoms: plan.fee,
              broadcast: validated.broadcast,
              ...(intent.kind === 'payment' ? { recipient: intent.recipient } : {}),
              ...(intent.asset ? { asset: intent.asset } : {}),
              ...(tokenAsset ? { tokenId: tokenAsset.tokenId } : {}),
              ...(paymentTokenMetadata ? { tokenMetadata: paymentTokenMetadata } : {}),
              ...(intent.kind === 'burn' && intent.commitmentHex
                ? { commitmentHex: intent.commitmentHex }
                : {}),
              ...(intent.memo ? { memo: intent.memo } : {}),
              ...(intent.orderId ? { orderId: intent.orderId } : {}),
              ...(intent.kind === 'payment' && intent.acceptedCouponTokenIds
                ? { acceptedCouponTokenIds: intent.acceptedCouponTokenIds }
                : {}),
              ...(intent.kind === 'payment' && intent.couponDiscountXpi
                ? { couponDiscountXpi: intent.couponDiscountXpi }
                : {}),
              ...(matchingCoupons.length > 0 ? { matchingCoupons } : {}),
              ...(validated.requestedCustomerInfo
                ? { requestedCustomerInfo: validated.requestedCustomerInfo }
                : {}),
              ...(sessionAllowancePreview
                ? {
                    sessionAllowancePreview,
                    sessionAllowance: sessionAllowancePreview,
                  }
                : {}),
            };

      const decision = await approve?.(approvalPayload, signal);
      if (signal?.aborted || !decision?.approved) {
        return errorResponse(validated.id, declinedError(request, walletName), walletName);
      }

      if (validated.requestedCustomerInfo && decision.customerInfo !== undefined) {
        customerInfo = validateCustomerInfo(
          decision.customerInfo,
          validated.requestedCustomerInfo,
        );
      }

      if (
        intent.kind === 'payment' &&
        typeof decision.redeemedCouponTokenId === 'string' &&
        /^[0-9a-f]{64}$/i.test(decision.redeemedCouponTokenId)
      ) {
        const chosenId = decision.redeemedCouponTokenId.toLowerCase();
        if (matchingCoupons.some((coupon) => coupon.tokenId === chosenId)) {
          redeemedCouponTokenId = chosenId;
        }
      }

      if (compoundAllowance && decision.grantSessionAllowance !== false) {
        const capOverride =
          decision.editedSessionAllowance !== undefined
            ? decision.editedSessionAllowance
            : decision.sessionAllowance !== undefined
              ? decision.sessionAllowance
              : null;
        const resolvedCaps = resolveSessionAllowanceCaps(
          {
            maxPerTxAtoms: compoundAllowance.maxPerTxAtoms,
            maxTotalAtoms: compoundAllowance.maxTotalAtoms,
          },
          capOverride,
        );
        if (!resolvedCaps.valid) {
          return errorResponse(
            validated.id,
            new WalletConnectError('invalid_request', resolvedCaps.error),
            walletName,
          );
        }
        effectiveCompoundAllowance = validateSessionAllowancePayload(
          {
            ...compoundAllowance,
            caip2: compoundAllowance.caip2 ?? validated.caip2,
            maxPerTxAtoms: resolvedCaps.maxPerTxAtoms,
            maxTotalAtoms: resolvedCaps.maxTotalAtoms,
          },
          now(),
          { requireScopedContractCall: true },
        );
      }
    }

    if (intent.expiresAt !== undefined && now() > intent.expiresAt) {
      allowanceReservation?.refund();
      return errorResponse(
        validated.id,
        new WalletConnectError('expired', 'Intent quote expired before signing.'),
        walletName,
      );
    }

    await assertLive?.();
    // From here on the transaction may reach the network, whatever happens to this window.
    if (validated.broadcast !== false) onSending?.();
    let tx;
    try {
      if (intent.kind === 'payment') {
        tx = tokenAsset
          ? await wallet.sendToken({
              recipient: { raw: intent.recipient },
              value: intent.amountAtoms,
              tokenId: tokenAsset.tokenId,
              expectedFee: plan.fee,
              broadcast: validated.broadcast,
            })
          : await wallet.sendNative({
              recipient: { raw: intent.recipient },
              value: intent.amountAtoms,
              expectedFee: plan.fee,
              broadcast: validated.broadcast,
            });
      } else if (intent.kind === 'burn') {
        tx = await wallet.sendBurn({
          amountAtoms: intent.amountAtoms,
          ...(tokenAsset ? { tokenId: tokenAsset.tokenId } : {}),
          ...(intent.commitmentHex ? { commitmentHex: intent.commitmentHex } : {}),
          expectedFee: plan.fee,
          broadcast: validated.broadcast,
        });
      } else {
        tx = await preparedContractCall.execute({
          broadcast: validated.broadcast,
        });
      }
    } catch (execError) {
      // Refund reserved session allowance if signing/broadcast failed before submission
      if (execError?.name !== 'NativeTransactionSubmissionError') {
        allowanceReservation?.refund();
      }
      throw execError;
    }

    let grantedSessionAllowance;
    try {
      await assertLive?.();
      if (effectiveCompoundAllowance && allowanceStore && (allowanceOrigin || isUnverifiedRelayed)) {
        await allowanceStore.ready?.();
        grantedSessionAllowance = allowanceStore.grantAllowance(
          allowanceOrigin,
          effectiveCompoundAllowance,
          now(),
          {
            ...(validAttestation ? { attestation: validAttestation } : {}),
            ...(dappPub ? { dappPub } : {}),
          },
        );
        await allowanceStore.flush?.();
      }
    } catch (error) {
      // The money is sent. "Vase is locked, try again" would make the user pay a second time.
      if (tx.broadcast === false) throw error;
    }

    const isLotusCaip2 = validated.caip2.startsWith('bip122:');
    const toDisplayTxid = (value) =>
      isLotusCaip2 && typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)
        ? wireTxidToRpcHex(value)
        : value;
    const txid = toDisplayTxid(tx.txid ?? tx.txHash);
    const txhash = tx.txHash ? toDisplayTxid(tx.txHash) : undefined;
    const result = {
      txid,
      ...(txhash ? { txhash } : {}),
      ...(tx.rawTx ? { rawTx: tx.rawTx } : {}),
      broadcast: tx.broadcast !== false,
      ...(customerInfo ? { customerInfo } : {}),
      ...(grantedSessionAllowance ? { sessionAllowance: grantedSessionAllowance } : {}),
      ...(redeemedCouponTokenId ? { redeemedCouponTokenId } : {}),
    };
    return successResponse(validated.id, result);
  } catch (error) {
    return errorResponse(id, toProtocolError(error), walletName);
  }
}

/**
 * Handle `wallet_requestSessionAllowance`, `wallet_revokeSessionAllowance`,
 * and `wallet_getSessionAllowanceStatus` bound strictly to `verifiedOrigin`.
 */
export async function handleSessionAllowanceRequest(
  request,
  { verifiedOrigin, originAttestation, dappPub, sasCode, signal } = {},
  {
    walletName = 'Vase',
    expectedCaip2,
    networkProfiles,
    resolveNetwork,
    allowanceStore = defaultSessionAllowanceStore,
    approveAllowance,
    assertLive,
    now = () => Date.now(),
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, declinedError(request, walletName), walletName);
    }
    const validAttestation = isOriginAttestation(originAttestation) ? originAttestation : null;
    const isUnverifiedRelayed = validAttestation?.kind === 'unverified-relayed';
    const origin = isUnverifiedRelayed
      ? validAttestation.claimedOrigin || `relay:${validAttestation.sessionId.slice(0, 12)}`
      : normalizeOrigin(
          validAttestation?.kind === 'browser-attested' || validAttestation?.kind === 'domain-attested'
            ? validAttestation.origin
            : verifiedOrigin,
        );

    await allowanceStore.ready?.();

    if (request?.method === 'wallet_revokeSessionAllowance') {
      const validated = validateSessionAllowanceControlRequest(request);
      const revoked = isUnverifiedRelayed
        ? allowanceStore.revokeRelayedSession?.(validAttestation.sessionId, dappPub) ?? false
        : allowanceStore.revokeAllowance(origin);
      await allowanceStore.flush?.();
      return successResponse(validated.id, { revoked, origin });
    }

    if (request?.method === 'wallet_getSessionAllowanceStatus') {
      const validated = validateSessionAllowanceControlRequest(request);
      const status = allowanceStore.getAllowanceStatusForOrigin(origin, now(), {
        ...(validAttestation ? { attestation: validAttestation } : {}),
        ...(dappPub ? { dappPub } : {}),
      });
      return successResponse(validated.id, status);
    }

    const validated = validateSessionAllowanceRequest(request, now());
    if (isUnverifiedRelayed) {
      assertUnverifiedRelayedAllowanceAllowed(validated.allowedKinds, validated.allowedBranchRoots);
    }
    let resolvedAllowanceNetwork = null;
    if (validated.caip2) {
      if (typeof resolveNetwork === 'function') {
        resolvedAllowanceNetwork = await resolveNetwork({ caip2: validated.caip2 });
        if (!resolvedAllowanceNetwork) {
          return errorResponse(
            validated.id,
            new WalletConnectError('invalid_request', `Unsupported network: ${validated.caip2}.`),
            walletName,
          );
        }
      } else if (networkProfiles) {
        resolvedAllowanceNetwork = resolveRequestedNetwork({ caip2: validated.caip2 }, networkProfiles);
      } else if (expectedCaip2 && validated.caip2 !== expectedCaip2) {
        return errorResponse(
          validated.id,
          new WalletConnectError(
            'invalid_request',
            `Unsupported network ${validated.caip2}; active wallet network is ${expectedCaip2}.`,
          ),
          walletName,
        );
      }
    }
    const allowanceBadge =
      resolvedAllowanceNetwork?.badge ??
      (validated.caip2 ? getNetworkBadge(validated.caip2, networkProfiles) : null);

    await assertLive?.();
    const approvalPayload = {
      kind: 'sessionAllowance',
      origin,
      domain: isUnverifiedRelayed ? origin : originDomain(origin),
      ...(validAttestation ? { originAttestation: validAttestation } : {}),
      ...(sasCode ? { sasCode } : {}),
      ...(validated.caip2 ? { caip2: validated.caip2 } : {}),
      ...(resolvedAllowanceNetwork?.networkId ? { network: resolvedAllowanceNetwork.networkId } : {}),
      ...(allowanceBadge ? { networkBadge: allowanceBadge } : {}),
      amountAtoms: validated.maxTotalAtoms,
      feeAtoms: 0n,
      broadcast: false,
      sessionAllowance: {
        origin,
        ...(validated.caip2 ? { caip2: validated.caip2 } : {}),
        maxPerTxAtoms: validated.maxPerTxAtoms,
        maxTotalAtoms: validated.maxTotalAtoms,
        allowedKinds: validated.allowedKinds,
        ...(validated.allowedBranchRoots
          ? { allowedBranchRoots: validated.allowedBranchRoots }
          : {}),
        ...(validated.allowedMethods
          ? { allowedMethods: validated.allowedMethods }
          : {}),
        expiresAt: validated.expiresAt,
        ...(validated.label ? { label: validated.label } : {}),
      },
    };

    const decision = await approveAllowance?.(approvalPayload, signal);
    if (signal?.aborted || !decision?.approved) {
      return errorResponse(validated.id, declinedError(request, walletName), walletName);
    }

    const capOverride =
      decision.sessionAllowance !== undefined
        ? decision.sessionAllowance
        : decision.maxPerTxAtoms !== undefined || decision.maxTotalAtoms !== undefined
          ? {
              maxPerTxAtoms: decision.maxPerTxAtoms,
              maxTotalAtoms: decision.maxTotalAtoms,
            }
          : null;
    const resolvedCaps = resolveSessionAllowanceCaps(
      {
        maxPerTxAtoms: validated.maxPerTxAtoms,
        maxTotalAtoms: validated.maxTotalAtoms,
      },
      capOverride,
    );
    if (!resolvedCaps.valid) {
      return errorResponse(
        validated.id,
        new WalletConnectError('invalid_request', resolvedCaps.error),
        walletName,
      );
    }

    await assertLive?.();
    const grantedRequest = {
      ...validated,
      maxPerTxAtoms: resolvedCaps.maxPerTxAtoms,
      maxTotalAtoms: resolvedCaps.maxTotalAtoms,
    };
    const status = allowanceStore.grantAllowance(origin, grantedRequest, now(), {
      ...(validAttestation ? { attestation: validAttestation } : {}),
      ...(dappPub ? { dappPub } : {}),
    });
    await allowanceStore.flush?.();
    return successResponse(validated.id, status);
  } catch (error) {
    return errorResponse(id, toProtocolError(error), walletName);
  }
}

/**
 * Handle `wallet_getFundingOutpoint`: returns one spendable native UTXO outpoint
 * (`txid`, `vout`, `valueAtoms`) for singleton token genesis minting (no signing).
 */
export async function handleGetFundingOutpointRequest(
  request,
  { signal } = {},
  {
    walletName = 'Vase',
    expectedCaip2,
    networkProfiles,
    resolveNetwork,
    getWallet,
    assertLive,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, declinedError(request, walletName), walletName);
    }
    const validated = validateGetFundingOutpointRequest(request);
    let resolvedNetwork = null;
    if (typeof resolveNetwork === 'function') {
      resolvedNetwork = await resolveNetwork({ caip2: validated.caip2 });
      if (!resolvedNetwork) {
        return errorResponse(
          validated.id,
          new WalletConnectError('invalid_request', `Unsupported network: ${validated.caip2}.`),
          walletName,
        );
      }
    } else if (networkProfiles) {
      resolvedNetwork = resolveRequestedNetwork({ caip2: validated.caip2 }, networkProfiles);
      if (!resolvedNetwork) {
        return errorResponse(
          validated.id,
          new WalletConnectError('invalid_request', `Unsupported network: ${validated.caip2}.`),
          walletName,
        );
      }
    } else if (expectedCaip2 && validated.caip2 !== expectedCaip2) {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'invalid_request',
          `Unsupported network ${validated.caip2}; active wallet network is ${expectedCaip2}.`,
        ),
        walletName,
      );
    }
    await assertLive?.();
    const wallet = await getWallet(resolvedNetwork ? { network: resolvedNetwork } : undefined);
    if (!wallet || typeof wallet.selectFundingOutpoint !== 'function') {
      return errorResponse(
        validated.id,
        new WalletConnectError('internal_error', 'Active wallet cannot select funding outpoints.'),
        walletName,
      );
    }
    const selected = await wallet.selectFundingOutpoint(validated.minAtoms ?? 0n);
    const isLotusCaip2 = validated.caip2.startsWith('bip122:');
    const displayTxid =
      isLotusCaip2 && typeof selected.txid === 'string' && /^[0-9a-f]{64}$/i.test(selected.txid)
        ? wireTxidToRpcHex(selected.txid)
        : selected.txid;
    return successResponse(validated.id, {
      txid: displayTxid,
      vout: selected.vout,
      valueAtoms: String(selected.valueAtoms),
    });
  } catch (error) {
    return errorResponse(id, toProtocolError(error), walletName);
  }
}
