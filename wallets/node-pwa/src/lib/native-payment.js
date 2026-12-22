import { fromRpc } from './amount.js';
import { lotusRpcHashOrder } from './lotus-rpc-hash.js';
import { bytesToHex, hexToBytes } from './mining-hashes.js';
import { encode } from './xpiaddr.js';

const HASH_HEX = /^[0-9a-f]{64}$/;
const ADDRESS_POLICY = /^00(?:00){8}01([0-9a-f]{64})010100$/;
const MAX_OUTPUT_ATOMS = 1n << 62n;

function rpcHashToRawHex(hex, rpcHashOrder) {
  if (rpcHashOrder === 'digest') return hex;
  return bytesToHex(hexToBytes(hex).reverse());
}

function plainOutput(output, rpcHashOrder) {
  if (output?.flags !== 0 || !Array.isArray(output.branches) || output.branches.length !== 1 ||
      typeof output.branches[0] !== 'string' || !HASH_HEX.test(output.branches[0]) ||
      !Array.isArray(output.paths) || output.paths.length !== 1 ||
      !Array.isArray(output.paths[0]) || output.paths[0].length !== 1 || output.paths[0][0] !== 0 ||
      typeof output.value_atoms !== 'string' || !/^[1-9][0-9]{0,18}$/.test(output.value_atoms)) {
    throw new Error('The wallet returned a payment output that could not be verified.');
  }
  const atoms = BigInt(output.value_atoms);
  if (atoms > MAX_OUTPUT_ATOMS) throw new Error('The wallet returned an invalid payment amount.');
  const rpcRoot = output.branches[0];
  return { atoms, root: rpcHashToRawHex(rpcRoot, rpcHashOrder), rpcRoot };
}

export async function reviewNativePayment(rpc, profile, wallet, funded, recipients) {
  const rpcHashOrder = lotusRpcHashOrder(profile);
  const { tx, chain_id: chainId } = await rpc.call('decodepsbt', [funded.psbt]) ?? {};
  if (chainId !== profile.network.chainid || tx?.version !== 7 ||
      typeof tx.txid !== 'string' || !HASH_HEX.test(tx.txid)) {
    throw new Error('The node could not verify the payment on this network.');
  }

  const change = funded.changepos === recipients.length;
  if ((!change && funded.changepos !== -1) || !Array.isArray(tx.vout) ||
      tx.vout.length !== recipients.length + Number(change)) {
    throw new Error('The wallet returned an unexpected number of payment outputs.');
  }
  const outputs = tx.vout.map((output) => plainOutput(output, rpcHashOrder));
  for (const [index, recipient] of recipients.entries()) {
    const expectedRoot = ADDRESS_POLICY.exec(recipient.nativePolicy)?.[1];
    if (outputs[index].atoms !== recipient.netUnits || outputs[index].root !== expectedRoot) {
      throw new Error('The wallet prepared a different recipient or amount.');
    }
  }
  if (change) {
    const { root, rpcRoot } = outputs.at(-1);
    const address = encode(profile.address.nativeHrp, hexToBytes(root));
    const owner = await rpc.call('getaddressinfo', [address], { wallet });
    if (owner?.native !== true || owner.root !== rpcRoot || owner.known_policy !== true || owner.ismine !== true) {
      throw new Error('The wallet could not verify that the change belongs to it.');
    }
  }
  return { txid: tx.txid, outputs };
}

function outputScript({ atoms, root }) {
  // The decoder's script for a plain native output includes its exact value,
  // single branch root, and the one path spending that branch.
  const value = new Uint8Array(8);
  new DataView(value.buffer).setBigUint64(0, atoms, true);
  return `00${bytesToHex(value)}01${root}010100`;
}

export async function verifyFinalNativePayment(rpc, wire, decimals, review) {
  const tx = await rpc.call('decoderawtransaction', [wire]);
  if (tx?.version !== 7 || tx.txid !== review.txid ||
      !Array.isArray(tx.vout) || tx.vout.length !== review.outputs.length ||
      !review.outputs.every((expected, index) => {
        const output = tx.vout[index];
        return output?.n === index && fromRpc(output.value, decimals) === expected.atoms &&
          output.scriptPubKey?.hex === outputScript(expected);
      })) {
    throw new Error('The signed payment does not match the reviewed payment.');
  }
}
