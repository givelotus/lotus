import { LOTUS_V2_REGTEST, encodeLotusV2KeyhashAddress, lotusV2Keyhash } from '@frank/nakamoto/lotus-v2';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { chronikLotusV2Indexer } from '#frank-lotus-wallet/chronik.ts';
import { LotusV2Wallet, browserLotusV2WalletStore } from '#frank-lotus-wallet/wallet.ts';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

export const labOrigin = 'http://127.0.0.1:4181';
export const labAmount = 1_000_000n;
// The recipient's x-only public key comes from the shared disposable scalar-1 vector.
const recipientKey = hexToBytes('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
export const labRecipient = encodeLotusV2KeyhashAddress(LOTUS_V2_REGTEST, lotusV2Keyhash(recipientKey));

export async function openLabWallet() {
  if (location.origin !== labOrigin || LOTUS_V2_REGTEST.chainId !== profile.signing_chain_id_hex) {
    throw new Error('Open the live wallet on its dedicated loopback origin.');
  }

  const response = await fetch('/node-profile');
  if (!response.ok) throw new Error('The isolated regtest node is unavailable.');
  const { genesis, checkpoint } = await response.json();
  if (genesis !== profile.genesis_rpc_hex || checkpoint?.height !== 1 || !/^[a-f0-9]{64}$/.test(checkpoint.hash)) {
    throw new Error('The regtest checkpoint does not match the lab profile.');
  }

  const chainIdentifier = LOTUS_V2_REGTEST.protocolId;
  const indexer = chronikLotusV2Indexer({ url: `${labOrigin}/chronik` });
  const seedName = `vase-regtest-disposable-seed:${checkpoint.hash}`;
  let seedHex = localStorage.getItem(seedName);
  if (seedHex === null) {
    seedHex = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(seedName, seedHex);
  }
  if (!/^[a-f0-9]{64}$/.test(seedHex)) throw new Error('The disposable wallet seed is invalid.');
  const seed = hexToBytes(seedHex);
  try {
    return await LotusV2Wallet.create({
      chainIdentifier,
      seed,
      checkpoint,
      indexer,
      storeFor: (firstAddress) => browserLotusV2WalletStore({
        chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
      }),
    });
  } finally {
    seed.fill(0);
  }
}
