import { activityCopy } from './coin-expiry.js';

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeHandle(value) {
  const raw = cleanText(value);
  if (!raw) return '';
  return raw.startsWith('@') ? raw : `@${raw}`;
}

/**
 * Truncates a Lotus address or payment code for subtle secondary display in History.
 * @param {string} address
 */
export function formatSecondaryAddress(address) {
  const raw = cleanText(address);
  if (!raw) return '';
  if (raw.length <= 22) return raw;
  return `${raw.slice(0, 10)}\u2026${raw.slice(-6)}`;
}

/**
 * Resolves human-readable primary title, handle, memo, and secondary address for a History row.
 * Prioritizes saved contact name / @handle and user memo/note cleanly, keeping raw addresses secondary.
 *
 * @param {object} record
 * @param {{
 *   contacts?: Record<string, string>,
 *   note?: string,
 * }} [context]
 */
export function resolveHistoryRowDisplay(record, { contacts = {}, note = '' } = {}) {
  const address = cleanText(record?.recipient || record?.counterparty || '');
  const contactName = address ? cleanText(contacts?.[address.toLowerCase()] ?? '') : '';

  const rawHandle = cleanText(
    record?.handle
    || record?.recipientHandle
    || record?.senderHandle
    || record?.counterpartyHandle
    || '',
  );
  const handle = rawHandle ? normalizeHandle(rawHandle) : '';
  const memo = cleanText(note || record?.note || record?.memo || '');

  // Determine the human-readable counterparty identity (contact name or @handle)
  let contactDisplay = contactName;
  let secondaryHandle = '';
  if (contactName && handle) {
    // Avoid duplicating handle if contact label already contains it
    if (!contactName.toLowerCase().includes(handle.toLowerCase())) {
      secondaryHandle = handle;
    }
  } else if (!contactName && handle) {
    contactDisplay = handle;
  }

  // Primary row title
  let title;
  let avatarName = '';
  if (record?.purpose === 'coin-renewal') {
    title = activityCopy.renewalTitle;
  } else if (record?.purpose === 'expired-claim') {
    title = activityCopy.claimedTitle;
  } else if (record?.purpose === 'wallet-transfer') {
    title = 'Moved between your wallets';
  } else if (contactDisplay) {
    title = contactDisplay;
    avatarName = contactDisplay.startsWith('@') ? contactDisplay.slice(1) : contactDisplay;
  } else if (record?.valueKind === 'net-wallet-debit') {
    title = 'Left this wallet';
  } else if (record?.maturing) {
    title = 'Mining reward';
  } else {
    title = record?.direction === 'sent' ? 'Sent' : 'Received';
  }

  const directionPrefix =
    !record?.purpose && contactDisplay
      ? (record?.direction === 'sent' ? 'To' : 'From')
      : '';

  const secondaryAddress =
    address && !record?.purpose
      ? formatSecondaryAddress(address)
      : '';

  return {
    title,
    directionPrefix,
    contactDisplay,
    secondaryHandle,
    avatarName,
    memo,
    secondaryAddress,
    fullAddress: address,
  };
}
