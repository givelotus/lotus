import {
  createLotusPaymentCodeOutputs,
} from '@givelotus/nakamoto/lotus';
import {
  bindLotusPaymentCodec,
  toHex,
} from '#frank-lotus-wallet/network.ts';
import {
  LOTUS_DUST_ATOMS,
  planLotusOutputs,
} from '#frank-lotus-wallet/wallet.ts';
import { randomBytes } from '@noble/hashes/utils';
import { isPaymentCodeAddress } from './contacts.js';
import { formatAtomsInput, parseLiveAmount } from './live-amount.js';
import { parseLiveRecipient } from './live-payment.js';
import {
  DEFAULT_PAYREQ_SERVER_ORIGIN,
  getContactAllowlistToken,
  sendPaymentReceipt,
} from './payreq-inbox.js';
import {
  convertAvuToAtoms,
  convertUsdToAtoms,
} from './price-reference.js';

export const RAIN_MIN_RECIPIENTS = 1;
export const RAIN_MAX_RECIPIENTS = 100;
export const RAIN_PERCENT_PRESETS = Object.freeze([1, 5, 10, 25]);
export const RAIN_DUST_LIMIT_ATOMS = LOTUS_DUST_ATOMS;
export const RAIN_NOTE_MAX_LENGTH = 280;

function defaultRandomUint32(bound) {
  if (!Number.isInteger(bound) || bound <= 0) {
    throw new RangeError('Random bound must be a positive integer.');
  }
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.getRandomValues) {
    return Math.floor(Math.random() * bound);
  }
  const maxUnbiased = Math.floor(0x1_0000_0000 / bound) * bound;
  const buf = new Uint32Array(1);
  while (true) {
    cryptoObj.getRandomValues(buf);
    if (buf[0] < maxUnbiased) {
      return buf[0] % bound;
    }
  }
}

/**
 * Computes `floor(spendableAtoms * percent / 100)` using exact BigInt arithmetic.
 */
export function computeRainPercentAtoms(spendableAtoms, percent) {
  if (typeof spendableAtoms !== 'bigint' || spendableAtoms < 0n) {
    throw new RangeError('Spendable balance must be a non-negative BigInt.');
  }
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError('Percentage must be an integer between 1 and 100.');
  }
  const total = (spendableAtoms * BigInt(percent)) / 100n;
  if (total <= 0n) {
    throw new Error('Selected percentage of spendable balance is zero.');
  }
  return total;
}

/**
 * Resolves the total Rain amount in atoms from either a balance percentage or
 * an exact XPI / AVU / USD input.
 */
export function resolveRainTotalAtoms({
  mode = 'percent',
  percent = 5,
  amountInput = '',
  unit = 'XPI',
  spendableAtoms = 0n,
  priceReference = null,
}) {
  if (mode === 'percent') {
    return computeRainPercentAtoms(spendableAtoms, percent);
  }
  const raw = typeof amountInput === 'string' ? amountInput.trim() : String(amountInput ?? '').trim();
  if (!raw) {
    throw new Error(`Enter a Rain amount in ${unit}.`);
  }
  if (unit === 'XPI') {
    return parseLiveAmount(raw);
  }
  if (unit === 'AVU' || unit === 'USD') {
    if (!/^\d+(?:\.\d{1,8})?$/.test(raw)) {
      throw new Error(`Enter a valid positive ${unit} amount.`);
    }
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      throw new Error(`Enter a valid positive ${unit} amount.`);
    }
    const atoms = unit === 'AVU'
      ? convertAvuToAtoms(numeric, priceReference)
      : convertUsdToAtoms(numeric, priceReference);
    if (atoms === null || atoms <= 0n) {
      throw new Error(`${unit} reference pricing is currently unavailable. Switch to XPI or %.`);
    }
    return atoms;
  }
  throw new Error(`Unsupported Rain unit: ${unit}`);
}

/**
 * Splits `totalAtoms` across `count` recipients using exact BigInt integer
 * division (`floor(totalAtoms / count)` + deterministic +1 atom remainder
 * distribution). Enforces `floor(totalAtoms / count) >= dustLimitAtoms`.
 */
export function splitRainAtoms(totalAtoms, count, dustLimitAtoms = RAIN_DUST_LIMIT_ATOMS) {
  if (typeof totalAtoms !== 'bigint' || totalAtoms <= 0n) {
    throw new RangeError('Total Rain amount must be a positive BigInt.');
  }
  if (!Number.isInteger(count) || count < RAIN_MIN_RECIPIENTS || count > RAIN_MAX_RECIPIENTS) {
    throw new RangeError(`Recipient count must be between ${RAIN_MIN_RECIPIENTS} and ${RAIN_MAX_RECIPIENTS}.`);
  }
  if (typeof dustLimitAtoms !== 'bigint' || dustLimitAtoms <= 0n) {
    throw new RangeError('Dust limit must be a positive BigInt.');
  }

  const n = BigInt(count);
  const base = totalAtoms / n;
  const remainder = totalAtoms % n;

  if (base < dustLimitAtoms) {
    throw new Error(
      `Each recipient would receive ${formatAtomsInput(base)} XPI, which is below the ${formatAtomsInput(dustLimitAtoms)} XPI dust limit. Increase the amount or select fewer recipients.`,
    );
  }

  const shares = new Array(count);
  for (let i = 0; i < count; i += 1) {
    shares[i] = BigInt(i) < remainder ? base + 1n : base;
  }
  return shares;
}

/**
 * Deduplicates contacts by normalized lowercase address and picks up to `count`
 * random contacts using Fisher-Yates shuffle.
 */
export function pickRandomRainRecipients(contacts, count = 5, rng = defaultRandomUint32) {
  if (!Array.isArray(contacts) || contacts.length === 0) {
    return [];
  }
  const targetCount = Math.max(
    RAIN_MIN_RECIPIENTS,
    Math.min(RAIN_MAX_RECIPIENTS, Math.trunc(Number(count) || RAIN_MIN_RECIPIENTS)),
  );
  const deduped = [];
  const seen = new Set();
  for (const contact of contacts) {
    const rawAddr = typeof contact?.address === 'string' ? contact.address.trim().toLowerCase() : '';
    if (!rawAddr || seen.has(rawAddr)) continue;
    seen.add(rawAddr);
    deduped.push({
      address: rawAddr,
      label: typeof contact?.label === 'string' ? contact.label.trim() : '',
    });
  }
  const pool = [...deduped];
  const take = Math.min(targetCount, pool.length);
  for (let i = 0; i < take; i += 1) {
    const j = i + rng(pool.length - i);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool.slice(0, take);
}

/**
 * Validates and normalizes the Rain recipient list against `chain`.
 */
export function validateRainRecipients(recipients, chain) {
  if (!Array.isArray(recipients) || recipients.length < RAIN_MIN_RECIPIENTS) {
    throw new Error('Select at least 1 recipient for Lotus Rain.');
  }
  if (recipients.length > RAIN_MAX_RECIPIENTS) {
    throw new Error(`Lotus Rain supports at most ${RAIN_MAX_RECIPIENTS} recipients per transaction.`);
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of recipients) {
    const rawAddress = typeof entry === 'string' ? entry : entry?.address;
    const canonical = parseLiveRecipient(rawAddress ?? '', chain);
    if (seen.has(canonical)) {
      throw new Error(`Duplicate recipient in Rain list: ${canonical}`);
    }
    seen.add(canonical);
    normalized.push({
      address: canonical,
      label: typeof entry?.label === 'string' ? entry.label.trim() : '',
    });
  }
  return normalized;
}

/**
 * Derives native output specs for a multi-output Rain transaction:
 * - Payment Code recipients get fresh stealth outputs (`IS_BURN` notification + one-time keyhash output).
 * - Direct address recipients get standard spendable keyhash outputs.
 */
export function buildRainOutputSpecs({
  recipients,
  shares,
  chain,
  randomBytesFn = randomBytes,
}) {
  if (!Array.isArray(recipients) || !Array.isArray(shares) || recipients.length !== shares.length) {
    throw new Error('Recipients and shares length mismatch.');
  }
  const codec = bindLotusPaymentCodec(chain);
  const binding = { chainId: chain.chainId, genesis: chain.genesisHash };
  const outputSpecs = [];
  const recipientShares = [];

  for (let i = 0; i < recipients.length; i += 1) {
    const recipient = recipients[i];
    const shareAtoms = shares[i];
    const parsed = codec.parseRecipient(recipient.address);

    if (parsed.paymentCode) {
      const ephemeral = randomBytesFn(32);
      try {
        const derived = createLotusPaymentCodeOutputs(
          chain,
          binding,
          parsed.paymentCode,
          ephemeral,
          shareAtoms,
        );
        outputSpecs.push(
          {
            kind: 'burn',
            value: derived.notification.value,
            branches: derived.notification.branches.map(toHex),
          },
          {
            kind: 'spendable',
            value: derived.payment.value,
            root: toHex(derived.payment.branches[0]),
          },
        );
      } finally {
        ephemeral.fill(0);
      }
      recipientShares.push({
        address: parsed.raw,
        label: recipient.label || '',
        amountAtoms: shareAtoms,
        isPaymentCode: true,
      });
    } else {
      outputSpecs.push({
        kind: 'spendable',
        value: shareAtoms,
        root: parsed.root,
      });
      recipientShares.push({
        address: parsed.raw,
        label: recipient.label || '',
        amountAtoms: shareAtoms,
        isPaymentCode: false,
      });
    }
  }

  return { outputSpecs, recipientShares };
}

/**
 * Estimates the network fee and inputs for a Rain transaction without signing or broadcasting.
 */
export async function previewLotusRain({
  wallet,
  chain,
  recipients,
  totalAtoms,
  dustLimitAtoms = RAIN_DUST_LIMIT_ATOMS,
}) {
  const normalized = validateRainRecipients(recipients, chain);
  const shares = splitRainAtoms(totalAtoms, normalized.length, dustLimitAtoms);
  const { outputSpecs, recipientShares } = buildRainOutputSpecs({
    recipients: normalized,
    shares,
    chain,
  });
  const feeRate = (await wallet.currentFeeRate()).atomsPerKcu;
  await wallet.finishPending();
  await wallet.sync();
  const plan = planLotusOutputs(wallet.coinList, outputSpecs, feeRate);
  return {
    recipients: recipientShares,
    totalAtoms,
    feeAtoms: plan.fee,
    totalWithFeeAtoms: totalAtoms + plan.fee,
    changeAtoms: plan.change ?? 0n,
    inputCount: plan.inputs.length,
    outputCount: outputSpecs.length + (plan.change !== undefined ? 1 : 0),
  };
}

/**
 * Executes a single atomic multi-output Lotus Rain transaction, broadcasts it,
 * and sends individual private E2E Rapture CBOR v1 `payment_receipt` messages
 * to each Payment Code recipient's `/api/v1/payreq/inbox`.
 *
 * Partial inbox delivery failures never fail the on-chain transaction.
 */
export async function executeLotusRain({
  wallet,
  chain,
  recipients,
  totalAtoms,
  dustLimitAtoms = RAIN_DUST_LIMIT_ATOMS,
  note = '',
  senderName = '',
  senderPaymentCode = '',
  senderKeys = null,
  checkpoint = '',
  payreqServerOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  fetchImpl = globalThis.fetch,
  randomBytesFn = randomBytes,
  onSigned = undefined,
}) {
  const normalized = validateRainRecipients(recipients, chain);
  const shares = splitRainAtoms(totalAtoms, normalized.length, dustLimitAtoms);
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, RAIN_NOTE_MAX_LENGTH) : '';

  const feeRate = (await wallet.currentFeeRate()).atomsPerKcu;
  await wallet.finishPending();
  await wallet.sync();

  let signed;
  let planFee = 0n;
  let recipientShares = [];
  let outputSpecs = [];

  signed = await wallet.exclusive(async () => {
    const built = buildRainOutputSpecs({
      recipients: normalized,
      shares,
      chain,
      randomBytesFn,
    });
    recipientShares = built.recipientShares;
    outputSpecs = built.outputSpecs;
    const plan = planLotusOutputs(wallet.coinList, built.outputSpecs, feeRate);
    planFee = plan.fee;

    const changeIndex = wallet.state.changeIndex;
    const finalOutputs = [...built.outputSpecs];
    if (plan.change !== undefined) {
      finalOutputs.push({
        kind: 'spendable',
        value: plan.change,
        root: wallet.rootAt(1, changeIndex),
      });
    }

    const tx = wallet.withResolvedInputSecrets(plan.inputs, (inputs) =>
      wallet.paymentCodec.signTransaction({ inputs, outputs: finalOutputs }),
    );

    wallet.persist({
      ...wallet.state,
      changeIndex: plan.change === undefined ? changeIndex : changeIndex + 1,
      pending: [
        ...wallet.state.pending,
        {
          txid: tx.txid,
          raw: tx.raw,
          inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
        },
      ],
      sends: [
        ...wallet.state.sends,
        {
          txid: tx.txid,
          recipient: normalized.length === 1
            ? normalized[0].address
            : `Lotus Rain (${normalized.length} recipients)`,
          value: totalAtoms.toString(),
          fee: plan.fee.toString(),
          recordedAt: Date.now(),
        },
      ],
    });
    wallet.inFlight.add(tx.txid);
    wallet.markClaims();
    return tx;
  });

  const broadcastResult = await wallet.broadcastSigned(signed, onSigned, (refusedRate) =>
    planLotusOutputs(wallet.coinList, outputSpecs, refusedRate).fee,
  );
  const txid = broadcastResult.txHash || broadcastResult.txid || signed.txid;

  // Bounce individual private E2E Rapture CBOR v1 payment_receipt messages.
  // Each recipient receives ONLY their own amount, txid, and note.
  const paymentCodeRecipients = recipientShares.filter(
    (entry) => entry.isPaymentCode || isPaymentCodeAddress(entry.address),
  );

  let notifiedCount = 0;
  const failedNotifications = [];

  if (senderKeys?.scanSecret && paymentCodeRecipients.length > 0) {
    const deliveries = await Promise.allSettled(
      paymentCodeRecipients.map((entry) =>
        sendPaymentReceipt({
          serverOrigin: payreqServerOrigin,
          recipientPaymentCode: entry.address,
          amountSats: Number(entry.amountAtoms),
          txid,
          note: cleanNote,
          senderName: typeof senderName === 'string' ? senderName.trim() : '',
          senderPaymentCode: typeof senderPaymentCode === 'string' ? senderPaymentCode : '',
          senderSecretKey: senderKeys.scanSecret,
          contactToken: checkpoint ? getContactAllowlistToken(checkpoint, entry.address) : '',
          fetchImpl,
        }),
      ),
    );
    deliveries.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        notifiedCount += 1;
      } else {
        failedNotifications.push({
          address: paymentCodeRecipients[index].address,
          error: outcome.reason?.message || 'Inbox delivery failed',
        });
      }
    });
  }

  return {
    txid,
    totalAtoms,
    feeAtoms: planFee,
    recipientCount: recipientShares.length,
    paymentCodeCount: paymentCodeRecipients.length,
    notifiedCount,
    failedNotifications,
    recipientShares,
  };
}
