import { decodeLotusAddress, encodeLotusAddress } from '@givelotus/nakamoto/lotus';
import { hexToBytes } from '@noble/hashes/utils';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

import vectors from '../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json' with { type: 'json' };

import { regtestProfile } from './connect-check.js';
import { admittedRegtestPaymentChain as chain } from './payment-chain.js';

if (chain.network !== profile.network || chain.address.hrp !== profile.address_hrp
    || chain.chainId !== profile.signing_chain_id_hex || regtestProfile.genesis_rpc_hex !== profile.genesis_rpc_hex
    || regtestProfile.source_commit !== profile.daemon) {
  throw new Error('The admitted Lotus regtest profile differs from the practice fixture.');
}

function fixtureAddress(note) {
  const vector = vectors.valid.find((candidate) => candidate.hrp === chain.address.hrp && candidate.note === note);
  if (!vector) throw new Error('A required regtest address vector is missing.');
  const address = encodeLotusAddress(chain, 0, hexToBytes(vector.root));
  if (address !== vector.address) throw new Error('Nakamoto regtest address differs from the Vase fixture.');
  return address;
}

export function parseRecipient(recipient) {
  if (typeof recipient !== 'string') throw new Error('Enter a Lotus practice address.');
  const address = recipient.trim();
  const decoded = decodeLotusAddress(chain, address);
  if (!decoded.ok) throw new Error('Enter a valid Lotus practice address.');
  if (decoded.value.type !== 0 || encodeLotusAddress(chain, 0, decoded.value.root) !== recipientAddress) {
    throw new Error('Use the example practice recipient for this preview.');
  }
  return recipientAddress;
}

export const receiveAddress = fixtureAddress("sha256('example branch root')");
export const recipientAddress = fixtureAddress('0x00..1f');
export const startingBalance = 25_000_000;
export { profile };

export function formatXpi(atoms) {
  // The live wallet may hold balances beyond Number's exact integer range.
  const amount = BigInt(atoms);
  const absolute = amount < 0n ? -amount : amount;
  const scale = 10n ** BigInt(profile.decimals);
  const whole = absolute / scale;
  const fraction = (absolute % scale).toString().padStart(profile.decimals, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${amount < 0n ? '-' : ''}${whole}.${fraction} XPI`;
}

export function preparePayment(recipient, amount, balance = startingBalance) {
  const recipientText = typeof recipient === 'string' ? recipient.trim() : '';
  const amountText = typeof amount === 'string' ? amount.trim() : '';
  if (!recipientText && !amountText) {
    throw new Error('Enter an amount in XPI and a recipient address.');
  }
  const address = parseRecipient(recipient);
  if (typeof amount !== 'string') {
    throw new Error('Enter an amount in XPI with up to six decimal places.');
  }
  if (/^-(?:\d+(?:\.\d+)?|\.\d+)$/.test(amountText)) {
    throw new Error('Enter a positive amount in XPI.');
  }
  if (!/^\d+(?:\.\d{1,6})?$/.test(amountText)) {
    throw new Error('Enter an amount in XPI with up to six decimal places.');
  }
  const [whole, fraction = ''] = amountText.split('.');
  const scale = 10n ** BigInt(profile.decimals);
  const amountAtomsBig = BigInt(whole) * scale + BigInt(fraction.padEnd(profile.decimals, '0'));
  if (amountAtomsBig <= 0n) {
    throw new Error('Enter a positive amount in XPI.');
  }
  const { fee_atoms: feeAtoms, total_debit_atoms: totalAtoms } = profile.observed_payment;
  if (amountAtomsBig > BigInt(balance)) {
    throw new Error('Amount exceeds available balance.');
  }
  if (amountAtomsBig !== BigInt(profile.observed_payment.send_atoms)) {
    throw new Error('The practice example payment sends exactly 1 XPI.');
  }
  if (BigInt(balance) < BigInt(totalAtoms)) {
    throw new Error('Amount exceeds available balance.');
  }
  return { recipient: address, amountAtoms: Number(amountAtomsBig), feeAtoms, totalAtoms };
}

export function makeReceipt(payment, number) {
  return {
    ...payment,
    id: `vase-practice-preview-${String(number).padStart(4, '0')}`,
    profile: profile.profile,
    network: profile.network,
    status: 'simulated',
    broadcast: false,
  };
}
