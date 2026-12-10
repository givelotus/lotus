import {
  WalletConnectError,
  errorResponse,
  originDomain,
  parseLotusTokenAsset,
  successResponse,
  validateCustomerInfo,
  validateFulfillIntentRequest,
} from '@givelotus/browser-connect/wallet';
import { prepareVerifiedContractCall } from './contract-call.js';

function extractRequestId(request) {
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
    ? request.id
    : '';
}

function toProtocolError(error) {
  if (error instanceof WalletConnectError) return error;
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
  { verifiedOrigin, signal } = {},
  {
    walletName = 'Vase',
    expectedCaip2,
    getWallet,
    approve,
    assertLive,
    now = () => Date.now(),
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, new WalletConnectError('user_rejected'), walletName);
    }

    const validated = validateFulfillIntentRequest(request, now());
    if (expectedCaip2 && validated.caip2 !== expectedCaip2) {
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
    const wallet = await getWallet?.();
    if (!wallet) {
      return errorResponse(
        validated.id,
        new WalletConnectError('wallet_locked'),
        walletName,
      );
    }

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
      preparedContractCall = await prepareVerifiedContractCall({
        intent,
        caip2: validated.caip2,
        wallet,
      });
    }

    await assertLive?.();
    const domain = verifiedOrigin ? originDomain(verifiedOrigin) : '';
    const approvalPayload =
      intent.kind === 'contractCall'
        ? {
            kind: 'contractCall',
            origin: verifiedOrigin ?? '',
            domain,
            caip2: validated.caip2,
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
          }
        : {
            kind: intent.kind,
            origin: verifiedOrigin ?? '',
            domain,
            caip2: validated.caip2,
            amountAtoms: intent.amountAtoms,
            feeAtoms: plan.fee,
            broadcast: validated.broadcast,
            ...(intent.kind === 'payment' ? { recipient: intent.recipient } : {}),
            ...(intent.asset ? { asset: intent.asset } : {}),
            ...(tokenAsset ? { tokenId: tokenAsset.tokenId } : {}),
            ...(intent.kind === 'burn' && intent.commitmentHex
              ? { commitmentHex: intent.commitmentHex }
              : {}),
            ...(intent.memo ? { memo: intent.memo } : {}),
            ...(intent.orderId ? { orderId: intent.orderId } : {}),
            ...(validated.requestedCustomerInfo
              ? { requestedCustomerInfo: validated.requestedCustomerInfo }
              : {}),
          };

    const decision = await approve?.(approvalPayload, signal);
    if (signal?.aborted || !decision?.approved) {
      return errorResponse(validated.id, new WalletConnectError('user_rejected'), walletName);
    }

    let customerInfo;
    if (validated.requestedCustomerInfo && decision.customerInfo !== undefined) {
      customerInfo = validateCustomerInfo(
        decision.customerInfo,
        validated.requestedCustomerInfo,
      );
    }

    if (intent.expiresAt !== undefined && now() > intent.expiresAt) {
      return errorResponse(
        validated.id,
        new WalletConnectError('expired', 'Intent quote expired before signing.'),
        walletName,
      );
    }

    await assertLive?.();
    let tx;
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

    await assertLive?.();
    const txid = tx.txid ?? tx.txHash;
    const result = {
      txid,
      ...(tx.txHash ? { txhash: tx.txHash } : {}),
      ...(tx.rawTx ? { rawTx: tx.rawTx } : {}),
      broadcast: tx.broadcast !== false,
      ...(customerInfo ? { customerInfo } : {}),
    };
    return successResponse(validated.id, result);
  } catch (error) {
    return errorResponse(id, toProtocolError(error), walletName);
  }
}
