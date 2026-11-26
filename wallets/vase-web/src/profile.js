import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

import vectors from '../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json' with { type: 'json' };

function fixtureAddress(note) {
  return vectors.valid.find((vector) => vector.hrp === profile.address_hrp && vector.note === note).address;
}

export const receiveAddress = fixtureAddress("sha256('example branch root')");
export const recipientAddress = fixtureAddress('0x00..1f');
export const startingBalance = 25_000_000;
export { profile };

export function formatXpi(atoms) {
  return `${(atoms / 10 ** profile.decimals).toFixed(profile.decimals).replace(/(\.\d\d.*?)0+$/, '$1')} XPI`;
}

export function preparePayment(recipient, amount, balance = startingBalance) {
  if (typeof recipient !== 'string' || recipient.trim() !== recipientAddress) {
    throw new Error('Use the example regtest recipient for this preview.');
  }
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
  return { recipient: recipientAddress, amountAtoms, feeAtoms, totalAtoms };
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
