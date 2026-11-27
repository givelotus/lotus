import { LOTUS_V2_REGTEST, decodeLotusV2Address, encodeLotusV2Address } from '@frank/nakamoto/lotus-v2';
import { hexToBytes } from '@noble/hashes/utils';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

import vectors from '../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json' with { type: 'json' };

import { regtestProfile } from './connect-check.js';

const chain = LOTUS_V2_REGTEST;
if (chain.network !== regtestProfile.rpc_network || chain.address.hrp !== regtestProfile.native_address_hrp
    || chain.chainId !== regtestProfile.signing_chain_id_hex) {
  throw new Error('Nakamoto regtest metadata differs from the generated Lotus profile.');
}

function fixtureAddress(note) {
  const vector = vectors.valid.find((candidate) => candidate.hrp === chain.address.hrp && candidate.note === note);
  if (!vector) throw new Error('A required regtest address vector is missing.');
  const address = encodeLotusV2Address(chain, 0, hexToBytes(vector.root));
  if (address !== vector.address) throw new Error('Nakamoto regtest address differs from the Vase fixture.');
  return address;
}

export function parseRecipient(recipient) {
  if (typeof recipient !== 'string') throw new Error('Enter a Lotus V2 regtest address.');
  const address = recipient.trim();
  const decoded = decodeLotusV2Address(chain, address);
  if (!decoded.ok) throw new Error('Enter a valid Lotus V2 regtest address.');
  if (decoded.value.type !== 0 || encodeLotusV2Address(chain, 0, decoded.value.root) !== recipientAddress) {
    throw new Error('Use the example regtest recipient for this preview.');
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
  const address = parseRecipient(recipient);
  if (typeof amount !== 'string' || !/^\d{1,2}(?:\.\d{1,6})?$/.test(amount.trim())) {
    throw new Error('Enter an amount in XPI with up to six decimal places.');
  }
  const [whole, fraction = ''] = amount.trim().split('.');
  const amountAtoms = Number(whole) * 10 ** profile.decimals + Number(fraction.padEnd(profile.decimals, '0'));
  if (amountAtoms !== profile.observed_payment.send_atoms) {
    throw new Error('The pinned example payment sends exactly 1 XPI.');
  }
  const { fee_atoms: feeAtoms, total_debit_atoms: totalAtoms } = profile.observed_payment;
  if (balance < totalAtoms) throw new Error('The fixture balance cannot cover this payment.');
  return { recipient: address, amountAtoms, feeAtoms, totalAtoms };
}

export function makeReceipt(payment, number) {
  return {
    ...payment,
    id: `vase-regtest-preview-${String(number).padStart(4, '0')}`,
    profile: profile.profile,
    network: profile.network,
    status: 'simulated',
    broadcast: false,
  };
}
