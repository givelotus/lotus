import { createBackupClient,createBackupAssertionPool,createBackupRequestPacer, BackupServiceError, sameWalletScope, matchWalletChain } from './account-backup-client.js';
import {
  createWalletEnvelope, unlockWalletEnvelope, updateWalletEnvelopeState, enrollWalletWrap, removeWalletWrap, deriveAccountWalletId, walletEnvelopeDigest,
} from './account-wallet-envelope.js';
import {
  archiveAccountWallet, inspectAccountWallet, saveAccountWallet, migrateAccountWallet, assertRemoteWalletRevision, recoverAccountWallet, recoverRemoteAccountWallet, recoverAccountWalletFromRemote, unlockAccountWallet, finalizeInterruptedMigration, inspectPreviousAccountWallet, recoverPreviousAccountWallet,
} from './account-wallet-local.js';
import { extractWalletNameFromStateBundle } from './account-state-sync.js';
import {
  buildVaseStateBundleBytes, collectLocalWalletState, normalizeWalletName, setStoredWalletName,
} from './device-pairing.js';
import { qualifiedHistoricalBackupProfile } from './testnet-review-profile.js';
import {
  belongsToPreviousTestnet, chainBoundBackupChain, knownNetworkBackupChain, networkBound,
  previousTestnetCheckpoints, resetTestnetBackupMessage,
} from './account-backup-network.js';
import { decodeRecoveryCode } from './recovery-code.js';
import { createAccountClient } from '../../../sdk/typescript/lotus-account/index.mjs';
import { selectWalletAccountRealm } from './account-realm.js';
import { deriveHdPath, deriveHdPrivate, hdPrivateFromSeed } from '@givelotus/nakamoto';
import {
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  LOTUS_TESTNET,
} from '@givelotus/nakamoto/lotus';
import { LOTUS_ACCOUNT_PATH } from '@givelotus/lotus-wallet';
import { bindLotusPaymentCodec, lotusXOnlyKey } from './lotus-wallet/network.ts';
import { lotusMainnetDescriptor } from './lotus-wallet/mainnet-chain.js';

export function shortWalletAddress(address) {
  const clean = typeof address === 'string' ? address.trim() : '';
  if (!clean) return '';
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 10)}…${clean.slice(-6)}`;
}

/**
 * Deterministically derives a wallet's default receiving address (receive index 0)
 * and reusable Type-2 payment code from its decrypted master seed. Both private
 * key trees live encrypted inside the wallet envelope; ephemeral key bytes are
 * zeroed immediately after derivation.
 */
export function deriveWalletPrimaryIdentifiers(seed, chain) {
  if (!(seed instanceof Uint8Array) || seed.length < 16 || !chain?.ChainID) {
    return { defaultAddress: '', paymentCode: '' };
  }
  const profileId = String(chain.ProfileID || '');
  const isMainnet = profileId === 'lotus-mainnet' || profileId.includes('mainnet');
  const genesis = typeof chain.Genesis === 'string' && /^[0-9a-f]{64}$/i.test(chain.Genesis) && !/^0+$/.test(chain.Genesis)
    ? chain.Genesis
    : '11'.repeat(32);
  const descriptor = isMainnet
    ? lotusMainnetDescriptor('lotus-mainnet', chain.ChainID, genesis)
    : LOTUS_TESTNET;
  let defaultAddress = '';
  let paymentCode = '';
  try {
    const master = hdPrivateFromSeed(seed);
    if (master.ok) {
      const account = deriveHdPath(master.value, LOTUS_ACCOUNT_PATH);
      if (account.ok) {
        const branch = deriveHdPrivate(account.value, 0);
        if (branch.ok) {
          const node = deriveHdPrivate(branch.value, 0);
          if (node.ok) {
            const secret = Uint8Array.from(node.value.privateKey.bytes);
            try {
              const codec = bindLotusPaymentCodec(descriptor);
              defaultAddress = codec.keyhashDestination(lotusXOnlyKey(secret)).address;
            } finally {
              secret.fill(0);
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: fall back to WalletID / Default label if derivation fails.
  }
  try {
    const paymentCodeKeys = deriveLotusPaymentCodeKeys(seed);
    try {
      paymentCode = encodeLotusPaymentCodeAddress(descriptor, paymentCodeKeys.code);
    } finally {
      paymentCodeKeys.scanSecret?.fill?.(0);
      paymentCodeKeys.spendSecret?.fill?.(0);
    }
  } catch {
    // Non-fatal: payment code display is optional.
  }
  return { defaultAddress, paymentCode };
}

function accountRealm() {
  return selectWalletAccountRealm(import.meta.env?.VITE_LOTUS_ACCOUNT_REALMS,globalThis.location?.origin);
}
export function newAccountClient() {
  const realm=accountRealm();
  if(!realm) throw new Error('Shared Lotus account authentication is not configured.');
  return createAccountClient({opaqueLoader:()=>import('@serenity-kit/opaque'),expectedServerKey:realm.serverPublicKey});
}
export function walletCredential(auth, kind) {
  const secret=kind==='opaque-export' ? auth.exportKey : auth.prfKey;
  if (!(secret instanceof Uint8Array) || !auth.credentialId || !Number.isSafeInteger(auth.keyEpoch)) {
    throw new Error(kind==='webauthn-prf'
      ? 'This passkey signed in but does not support wallet unlock. Use your Lotus account password or recovery code.'
      : 'The Lotus account could not provide a wallet unlock key.');
  }
  return {kind,credentialId:auth.credentialId,keyEpoch:auth.keyEpoch,secret};
}
export function clearAuthMaterial(auth) {
  auth?.exportKey?.fill?.(0);
  auth?.prfKey?.fill?.(0);
}
export function clearUnlocked(opened) {
  opened?.seed?.fill?.(0);
  opened?.dek?.fill?.(0);
}
function assertNotPreviousTestnet(record, auth, chain) {
  if (record?.scope?.AccountID === auth.accountId && belongsToPreviousTestnet(record.scope, chain)) {
    throw new Error(resetTestnetBackupMessage);
  }
}
function assertAccountRecord(record, auth, chain) {
  assertNotPreviousTestnet(record, auth, chain);
  if (!record || record.scope.AccountID!==auth.accountId) {
    throw new Error('This browser’s stored wallet belongs to a different Lotus account. Use “Switch or reset wallet in this browser” below to sign in with this account.');
  }
  if (!matchWalletChain(record.scope,chain)) {
    throw new Error('This browser’s stored wallet belongs to a different Lotus network. Use “Switch or reset wallet in this browser” below to switch or restore on this network.');
  }
}
// Another backup under the same account is either bound to the network this
// wallet is on (same signing domain) or names a chain recorded in the bundled
// registry. The caller refuses a scope that differs from the result.
function trustedOtherBackupChain(scope,chain) {
  if(networkBound(scope))return knownNetworkBackupChain(scope,chain);
  return chainBoundBackupChain(scope.ProfileID,qualifiedHistoricalBackupProfile(scope.ProfileID,scope.Checkpoint));
}
function equalSeed(a,b) {
  return a?.length===b?.length && a.every((byte,index)=>byte===b[index]);
}
const RAW_ENVELOPE_UNLOCK_ERROR = 'Could not unlock this wallet envelope with the selected credential.';

export function formatAccountWalletUnlockError(failure, credentialKind) {
  const message = failure instanceof Error ? failure.message : String(failure ?? '');
  if (!message.includes(RAW_ENVELOPE_UNLOCK_ERROR)) {
    return failure instanceof Error ? failure : new Error(message || 'Could not unlock this wallet.');
  }
  if (credentialKind === 'webauthn-prf') {
    return new Error(
      'This passkey isn’t linked to your wallet yet. Sign in with your Lotus Account password once to unlock your wallet, then add this passkey under Account & Security.',
      { cause: failure },
    );
  }
  return new Error(
    'Could not unlock this wallet with your Lotus Account password. If you reset your account password, use your Recovery Code to restore access.',
    { cause: failure },
  );
}

export async function openLocalPasskeyWallet(authority, record, mapping, checkpoint) {
  if(!record?.passkeyCredentials.some(item=>item.credentialId===mapping.credentialId && item.publicCredentialId===mapping.publicCredentialId)) {
    throw new Error('This passkey is not enrolled for wallet unlock.');
  }
  const rpId=accountRealm()?.rpId;
  if(!rpId)throw new Error('Offline passkey unlock is not configured for this wallet. Sign in online.');
  const wrap=record.envelope.Wraps.find(item=>item.Kind==='webauthn-prf'&&item.CredentialID===mapping.credentialId);
  const secret=await authority.evaluatePasskeyPRF(mapping.publicCredentialId,{rpId});
  try {
    if(!secret||!wrap)throw new Error('This passkey cannot unlock the local wallet.');
    return await unlockAccountWallet(checkpoint,{
      kind:'webauthn-prf',credentialId:wrap.CredentialID,keyEpoch:wrap.KeyEpoch,secret},record);
  }catch(failure){
    throw formatAccountWalletUnlockError(failure,'webauthn-prf');
  }finally{secret?.fill(0);}
}
export async function inspectCloudWallets(authority, auth, chain, { credential } = {}) {
  const assertionPool=createBackupAssertionPool(authority,auth);
  const api=createBackupClient(authority,auth,chain,{assertionPool});
  try {
    await api.qualify();
    const records = await api.listAllScopes();
    const previousTestnet = records.some(record => !record.deleted && belongsToPreviousTestnet(record.scope, chain))
      || previousTestnetCheckpoints(chain.ChainID).some(checkpoint =>
        [inspectAccountWallet, inspectPreviousAccountWallet].some(inspect => {
          try {
            const record = inspect(checkpoint);
            return record?.scope.AccountID === auth.accountId && belongsToPreviousTestnet(record.scope, chain);
          } catch { return false; }
        }));
    const chainBackups = records.filter(record => matchWalletChain(record.scope, chain));
    if (!credential) {
      return { backups: chainBackups, previousTestnet };
    }
    const enriched = [];
    for (const record of chainBackups) {
      if (record.deleted) {
        enriched.push({ ...record, walletName: '', defaultAddress: '', paymentCode: '' });
        continue;
      }
      let opened = null;
      let walletName = '';
      let defaultAddress = '';
      let paymentCode = '';
      try {
        const remote = await api.get(record.scope);
        opened = await unlockWalletEnvelope(remote.scope, remote.envelope, credential);
        walletName = extractWalletNameFromStateBundle(opened.stateBundle);
        const ids = deriveWalletPrimaryIdentifiers(opened.seed, chain);
        defaultAddress = ids.defaultAddress;
        paymentCode = ids.paymentCode;
      } catch {
        // Non-fatal: keep fallback if a backup uses another credential or has no state bundle.
      } finally {
        clearUnlocked(opened);
      }
      enriched.push({ ...record, walletName, defaultAddress, paymentCode });
    }
    return { backups: enriched, previousTestnet };
  }
  finally {assertionPool.clear();api.close();}
}

// A recovery code authenticates the immutable wallet identity, not the
// current account credential or a stale local backup revision. Explicitly
// reconcile the trusted server revision and preserve encrypted prior copies
// before any recovered-credential CAS. A deletion tombstone is not a backup.
async function confirmRecoveryIdentity(scope,recovered) {
  if(await deriveAccountWalletId(scope,recovered)!==scope.WalletID) {
    throw new Error('This recovery code belongs to a different wallet or Lotus account.');
  }
}
async function verifyRecoveredUpload(api, scope, recovered, credential, ensureCurrent, checkpoint) {
  const current=inspectAccountWallet(checkpoint);
  if(!current||!sameWalletScope(scope,current.scope))throw new Error('The recovered wallet changed. Reload Vase.');
  let proof,saved;
  try {
    proof=await unlockWalletEnvelope(scope,current.envelope,credential);
    if(!equalSeed(proof.seed,recovered))throw new Error('The recovered wallet differs from your recovery code.');
    ensureCurrent();
    const written=await api.put(scope,current.revision,current.envelope);
    const readback=await api.get(scope);
    if(readback.revision!==written.revision||await walletEnvelopeDigest(readback.envelope)!==await walletEnvelopeDigest(current.envelope)) {
      throw new Error('The updated encrypted backup could not be verified.');
    }
    ensureCurrent();
    saved=await saveAccountWallet(scope,readback.envelope,credential,{slot:checkpoint,expected:current,revision:readback.revision,synced:true});
    ensureCurrent();
    return saved;
  }catch(failure){clearUnlocked(saved);throw failure;}
  finally{clearUnlocked(proof);}
}
async function recoverLocalFromCode(scope,prior,recovered,credential,checkpoint) {
  if(prior)return recoverAccountWallet(scope,prior,recovered,credential,{slot:checkpoint});
  const envelope=await createWalletEnvelope(scope,recovered,credential);
  return saveAccountWallet(scope,envelope,credential,{slot:checkpoint,expected:null,revision:0,synced:false});
}
async function recoverAndUpdateServer({api,prior,selected,auth,chain,checkpoint,recovered,credential,
  ensureCurrent,confirm,allowUnreadableReplacement}) {
  if(!confirm)throw new Error('Confirm recovery and updating the encrypted server backup.');
  const anchor=prior??selected;
  assertAccountRecord(anchor,auth,chain);
  const scope=anchor.scope;
  await confirmRecoveryIdentity(scope,recovered);
  ensureCurrent();
  await api.qualify();
  // Refresh metadata; never reuse a stale selected list revision for DELETE
  // or PUT. An unexpected absence is not permission to recreate data.
  const latest=(await api.listAllScopes()).find(item=>sameWalletScope(item.scope,scope));
  if(!latest)throw new Error('No current server backup of this wallet was found. Recover locally and opt in to a new backup separately.');
  if(latest.revision<anchor.revision || (prior&&latest.revision===prior.revision&&latest.deleted!==prior.deleted)) {
    throw new Error('The server backup revision is older or inconsistent. Nothing has been replaced.');
  }
  let localOpened,synced;
  try {
    if(latest.deleted) {
      // Recovery does not silently reverse a user's previous backup deletion.
      await assertRemoteWalletRevision(prior,scope,null,latest.revision,{deleted:true});
      ensureCurrent();
      localOpened=await recoverAccountWalletFromRemote(scope,prior,null,latest.revision,recovered,credential,{deleted:true,slot:checkpoint});
      ensureCurrent();
      return {...localOpened,notice:'Wallet recovered locally. The server backup remains deleted; choose to back up again in settings if you want.'};
    }
    let remote;
    try {remote=await api.get(scope);}
    catch(failure){
      if(!(failure instanceof BackupServiceError)||failure.status!==503)throw failure;
      if(!allowUnreadableReplacement)throw new Error('The server backup is unreadable or unavailable. Recover locally, or explicitly confirm deletion and recreation of the unreadable backup.', { cause: failure });
      // The old encrypted server record cannot be read. First ensure a
      // verified local recovery exists. Only then delete the exact fresh
      // listed revision on the user's separate destructive confirmation.
      ensureCurrent();
      localOpened=await recoverLocalFromCode(scope,prior,recovered,credential,checkpoint);
      ensureCurrent();
      const tombstone=await api.delete(scope,latest.revision);
      if(!tombstone.deleted||tombstone.revision!==latest.revision+1)throw new Error('The unreadable backup deletion could not be verified.', { cause: failure });
      ensureCurrent();
      const current=inspectAccountWallet(checkpoint);
      synced=await saveAccountWallet(scope,current.envelope,credential,{slot:checkpoint,expected:current,revision:tombstone.revision,synced:true,deleted:true});
      clearUnlocked(synced);synced=null;
      ensureCurrent();
      synced=await verifyRecoveredUpload(api,scope,recovered,credential,ensureCurrent,checkpoint);
      clearUnlocked(localOpened);localOpened=null;
      ensureCurrent();
      return {...synced,notice:'Wallet recovered. The explicitly deleted unreadable server backup was recreated and verified.'};
    }
    // Do not replace a record that changed between the fresh list and GET.
    if(remote.revision!==latest.revision)throw new Error('The server backup changed while checking it. Repeat recovery to verify the latest copy.');
    await assertRemoteWalletRevision(prior,scope,remote.envelope,remote.revision);
    ensureCurrent();
    localOpened=await recoverAccountWalletFromRemote(scope,prior,remote.envelope,remote.revision,recovered,credential,{slot:checkpoint});
    ensureCurrent();
    synced=await verifyRecoveredUpload(api,scope,recovered,credential,ensureCurrent,checkpoint);
    clearUnlocked(localOpened);localOpened=null;
    ensureCurrent();
    return {...synced,notice:'Wallet recovered and the latest encrypted server backup updated and verified.'};
  }catch(failure){
    clearUnlocked(localOpened);clearUnlocked(synced);
    // No blind retry after a conflicting revision or ambiguous mutation.
    // Verified local recovery/archives remain available if already saved.
    throw failure;
  }
}

// Caller holds the wallet's exclusive Web Lock. The current check is made
// before every persistent transition, including after network round trips.
export async function openAccountWallet({action, auth, credential, authority, chain, checkpoint,
  selected,legacyPassword,legacySeed,recoveryCode,walletName,backupNow=true,ensureCurrent,confirm=false,allowUnreadableReplacement=false}) {
  const api=createBackupClient(authority,auth,chain);
  let prior,opened;
  try {
    if(action==='recover-previous') {
      if(!confirm)throw new Error('Confirm restoring the previous encrypted local copy.');
      const previous=inspectPreviousAccountWallet(checkpoint);
      assertAccountRecord(previous,auth,chain);
      ensureCurrent();
      opened=await recoverPreviousAccountWallet(checkpoint,previous,credential);
      ensureCurrent();
      return opened;
    }
    prior=inspectAccountWallet(checkpoint);
    if (action==='unlock') {
      assertAccountRecord(prior,auth,chain);
      opened=await unlockAccountWallet(checkpoint,credential,prior);
      ensureCurrent();
      return opened;
    }
    if(action==='restore-current') {
      if(!confirm)throw new Error('Confirm restoring the newer encrypted server copy.');
      assertAccountRecord(prior,auth,chain);
      await api.qualify();
      const remote=await api.get(prior.scope);
      await assertRemoteWalletRevision(prior,remote.scope,remote.envelope,remote.revision);
      ensureCurrent();
      opened=await saveAccountWallet(remote.scope,remote.envelope,credential,{slot:checkpoint,expected:prior,revision:remote.revision,synced:true});
      await finalizeInterruptedMigration(checkpoint,opened.seed,inspectAccountWallet(checkpoint));
      ensureCurrent();
      return opened;
    }
    if(action==='recover-account'||action==='recover-account-server') {
      if(credential.kind!=='opaque-export') throw new Error('Sign in with your Lotus account password to recover this wallet.');
      assertNotPreviousTestnet(prior ?? selected, auth, chain);
      const recovered=decodeRecoveryCode(recoveryCode,checkpoint);
      try {
        if(action==='recover-account-server') {
          opened=await recoverAndUpdateServer({api,prior,selected,auth,chain,checkpoint,recovered,credential,
            ensureCurrent,confirm,allowUnreadableReplacement});
          ensureCurrent();
          return opened;
        }
        if(prior) {
          assertAccountRecord(prior,auth,chain);
          ensureCurrent();
          opened=await recoverAccountWallet(prior.scope,prior,recovered,credential,{slot:checkpoint});
        }else{
          await api.qualify();
          if(!selected) throw new Error('Choose the existing wallet backup to recover.');
          assertAccountRecord(selected,auth,chain);
          await confirmRecoveryIdentity(selected.scope,recovered);
          ensureCurrent();
          if(selected.deleted) {
            const latest=(await api.listAllScopes()).find(item=>sameWalletScope(item.scope,selected.scope));
            if(!latest||!latest.deleted||latest.revision<selected.revision)throw new Error('The server backup changed. Choose the latest backup again.');
            opened=await recoverAccountWalletFromRemote(latest.scope,null,null,latest.revision,recovered,credential,{deleted:true,slot:checkpoint});
          }else{
            let remote;
            try{remote=await api.get(selected.scope);}
            catch(failure){
              if(!(failure instanceof BackupServiceError)||failure.status!==503)throw failure;
              // The code still proves the exact selected wallet identity.
              // No deletion or server write is implied by local recovery.
              ensureCurrent();
              opened=await recoverLocalFromCode(selected.scope,null,recovered,credential,checkpoint);
            }
            if(remote){
              if(remote.revision<selected.revision)throw new Error('The backup service returned an older revision.');
              ensureCurrent();
              opened=await recoverRemoteAccountWallet(remote.scope,remote.envelope,remote.revision,recovered,credential,{slot:checkpoint});
            }
          }
        }
        await finalizeInterruptedMigration(checkpoint,opened.seed,inspectAccountWallet(checkpoint));
        ensureCurrent();
        return opened;
      } finally{recovered.fill(0);}
    }
    if(action==='switch-wallet') {
      if(!confirm) throw new Error('Confirm switching to this encrypted wallet.');
      if(!selected || selected.deleted) throw new Error('Choose an available encrypted wallet to open.');
      assertAccountRecord(selected,auth,chain);
      if(prior && sameWalletScope(prior.scope,selected.scope)) {
        throw new Error('This wallet is already open in this browser.');
      }
      await api.qualify();
      const remote=await api.get(selected.scope);
      if(remote.revision<selected.revision) throw new Error('The backup service returned an older revision.');
      const verified=await unlockWalletEnvelope(remote.scope,remote.envelope,credential);
      const targetWalletName=extractWalletNameFromStateBundle(verified.stateBundle);
      clearUnlocked(verified);
      ensureCurrent();
      if(prior) archiveAccountWallet(checkpoint,prior);
      opened=await saveAccountWallet(remote.scope,remote.envelope,credential,{
        slot:checkpoint,
        expected:null,
        revision:remote.revision,
        synced:true,
        passkeyCredentials:credential.kind==='webauthn-prf'?[{credentialId:auth.credentialId,publicCredentialId:auth.publicCredentialId}]:[],
      });
      setStoredWalletName(checkpoint,targetWalletName);
      ensureCurrent();
      return {...opened,walletName:targetWalletName};
    }
    if(action==='create-named') {
      if(prior && !confirm) throw new Error('Confirm switching to a new wallet in this browser.');
      const cleanName=normalizeWalletName(walletName || '');
      await api.qualify();
      const seed=crypto.getRandomValues(new Uint8Array(32));
      try {
        const binding={AccountID:auth.accountId,...chain};
        const scope={...binding,WalletID:await deriveAccountWalletId(binding,seed)};
        const stateBundle=cleanName ? buildVaseStateBundleBytes({checkpoint,walletName:cleanName}) : undefined;
        let envelope=await createWalletEnvelope(scope,seed,credential,{stateBundle});
        let revision=0;
        let synced=false;
        if(backupNow) {
          ensureCurrent();
          const remote=await api.put(scope,0,envelope);
          const readback=await api.get(scope);
          if(readback.revision!==remote.revision||await walletEnvelopeDigest(readback.envelope)!==await walletEnvelopeDigest(envelope)) {
            throw new Error('The new wallet backup could not be verified after upload.');
          }
          envelope=readback.envelope;
          revision=readback.revision;
          synced=true;
        }
        ensureCurrent();
        if(prior) archiveAccountWallet(checkpoint,prior);
        opened=await saveAccountWallet(scope,envelope,credential,{
          slot:checkpoint,
          expected:null,
          revision,
          synced,
          passkeyCredentials:credential.kind==='webauthn-prf'?[{credentialId:auth.credentialId,publicCredentialId:auth.publicCredentialId}]:[],
        });
        setStoredWalletName(checkpoint,cleanName);
        ensureCurrent();
        return {...opened,walletName:cleanName};
      } finally {seed.fill(0);}
    }
    if(prior) throw new Error('This browser already has an account wallet. Unlock it rather than replacing it.');
    if(action==='restore') {
      if(!selected || selected.deleted) throw new Error('Choose an available encrypted backup.');
      assertAccountRecord(selected,auth,chain);
      await api.qualify();
      const remote=await api.get(selected.scope);
      if(remote.revision<selected.revision) throw new Error('The backup service returned an older revision.');
      await assertRemoteWalletRevision(prior,remote.scope,remote.envelope,remote.revision);
      ensureCurrent();
      opened=await saveAccountWallet(remote.scope,remote.envelope,credential,{slot:checkpoint,expected:null,revision:remote.revision,synced:true,passkeyCredentials:credential.kind==='webauthn-prf'?[{credentialId:auth.credentialId,publicCredentialId:auth.publicCredentialId}]:[]});
      ensureCurrent();
      return opened;
    }
    if(action==='create') {
      await api.qualify();
      const existing=await api.list();
      if(existing.some(record=>!record.deleted)) throw new Error('An encrypted backup already exists. Restore it instead of creating another wallet.');
      let reusedSeed=null;
      try {
        // Option A seamless upgrade: if this Lotus account already has an
        // active encrypted wallet on another network (e.g. testnet -> mainnet),
        // unlock and reuse that master seed under the new network's signing
        // domain so the user lands in a 0-balance wallet with the same keys.
        const otherScopes=(await api.listAllScopes()).filter(
          item=>!item.deleted && item.scope.AccountID===auth.accountId && item.scope.ProfileID!==chain.ProfileID,
        );
        for (const candidate of otherScopes) {
          const candidateChain={
            ProfileID:candidate.scope.ProfileID,
            ChainID:candidate.scope.ChainID,
            Genesis:candidate.scope.Genesis,
            Checkpoint:candidate.scope.Checkpoint,
          };
          const sourceApi=createBackupClient(authority,auth,candidateChain);
          try {
            const remote=await sourceApi.get(candidate.scope);
            const unlocked=await unlockWalletEnvelope(remote.scope,remote.envelope,credential);
            reusedSeed=new Uint8Array(unlocked.seed);
            clearUnlocked(unlocked);
            break;
          } catch {
            // Ignore backups wrapped with a different credential or retired scope.
          } finally {
            sourceApi.close();
          }
        }
      } catch {
        // Non-fatal: fall back to generating a fresh seed if cross-network lookup fails.
      }
      const seed=reusedSeed ?? crypto.getRandomValues(new Uint8Array(32));
      try {
        const binding={AccountID:auth.accountId,...chain};
        const scope={...binding,WalletID:await deriveAccountWalletId(binding,seed)};
        const cleanName=normalizeWalletName(walletName || '');
        const stateBundle=cleanName ? buildVaseStateBundleBytes({checkpoint,walletName:cleanName}) : undefined;
        let envelope=await createWalletEnvelope(scope,seed,credential,{stateBundle});
        let revision=0;
        let synced=false;
        if(backupNow) {
          ensureCurrent();
          try {
            const remote=await api.put(scope,0,envelope);
            const readback=await api.get(scope);
            if(readback.revision===remote.revision && await walletEnvelopeDigest(readback.envelope)===await walletEnvelopeDigest(envelope)) {
              envelope=readback.envelope;
              revision=readback.revision;
              synced=true;
            }
          } catch {
            // Non-fatal: keep the newly created wallet locally (revision 0) and
            // auto-backup on next online unlock rather than failing wallet creation.
          }
        }
        ensureCurrent();
        opened=await saveAccountWallet(scope,envelope,credential,{slot:checkpoint,expected:null,revision,synced,passkeyCredentials:credential.kind==='webauthn-prf'?[{credentialId:auth.credentialId,publicCredentialId:auth.publicCredentialId}]:[]});
        if(cleanName) setStoredWalletName(checkpoint,cleanName);
        ensureCurrent();
        return opened;
      } finally {seed.fill(0);}
    }
    if(action==='migrate') {
      const binding={AccountID:auth.accountId,...chain};
      if(!(legacySeed instanceof Uint8Array)) throw new Error('Unlock this wallet before connecting your Lotus account.');
      const scope={...binding,WalletID:await deriveAccountWalletId(binding,legacySeed)};
      ensureCurrent();
      opened=await migrateAccountWallet(checkpoint,legacyPassword,scope,credential,legacySeed);
      if(!equalSeed(opened.seed,legacySeed)) throw new Error('Account migration did not preserve the open wallet.');
      ensureCurrent();
      if(backupNow) {
        const migratedRecord=inspectAccountWallet(checkpoint);
        if(migratedRecord && sameWalletScope(migratedRecord.scope,scope) && migratedRecord.revision===0 && !migratedRecord.deleted) {
          try {
            await api.qualify();
            ensureCurrent();
            let envelope=migratedRecord.envelope;
            const localState=collectLocalWalletState(checkpoint);
            const hasStatePayload=Boolean(localState.walletName)
              || localState.contactRecords.length > 0 || localState.txNotes.length > 0
              || localState.pendingGifts.length > 0 || localState.pendingSwaps.length > 0
              || localState.blockedSenders.length > 0 || Boolean(localState.passwordRecipesVault);
            if(hasStatePayload) {
              const stateBytes=buildVaseStateBundleBytes({
                checkpoint,
                walletName:localState.walletName,
                contactRecords:localState.contactRecords,
                txNotes:localState.txNotes,
                shippingProfile:localState.shippingProfile,
                pendingGifts:localState.pendingGifts,
                pendingSwaps:localState.pendingSwaps,
                blockedSenders:localState.blockedSenders,
                preferences:localState.preferences,
                passwordRecipesVault:localState.passwordRecipesVault,
              });
              envelope=await updateWalletEnvelopeState(scope,envelope,opened,stateBytes);
            }
            const remote=await api.put(scope,0,envelope);
            const readback=await api.get(scope);
            if(readback.revision===remote.revision && await walletEnvelopeDigest(readback.envelope)===await walletEnvelopeDigest(envelope)) {
              ensureCurrent();
              const syncedOpened=await saveAccountWallet(scope,readback.envelope,credential,{
                slot:checkpoint,
                expected:migratedRecord,
                revision:readback.revision,
                synced:true,
                passkeyCredentials:migratedRecord.passkeyCredentials,
              });
              clearUnlocked(opened);
              opened=syncedOpened;
            }
          } catch {
            // Non-fatal (including 409 if this exact wallet already exists on the
            // server): preserve the locally migrated wallet untouched.
          }
        }
      }
      ensureCurrent();
      return opened;
    }
    throw new Error('Unknown account wallet action.');
  } catch(error) {clearUnlocked(opened);throw formatAccountWalletUnlockError(error,credential?.kind);}
  finally {api.close();}
}

// Writes are explicit and use a scope bound to the local authenticated wallet.
// Never use server revision from a list to force-overwrite divergent ciphertext.
async function eligibleCredentialIds(authority,auth) {
  const account=await authority.account();
  if(account.accountId!==auth.accountId||account.credentialEpoch!==auth.credentialEpoch||!account.opaqueCredentialId)throw new Error('The account credentials changed. Sign in again.');
  const passkeys=await authority.listPasskeys();
  return new Set([account.opaqueCredentialId,...passkeys.map(key=>key.credentialId)]);
}
async function eligibleWalletEnvelope(record,unlocked,authority,auth,knownAllowed) {
  const allowed=knownAllowed??await eligibleCredentialIds(authority,auth);
  let envelope=record.envelope;
  for(const wrap of envelope.Wraps.slice()) {
    if(!allowed.has(wrap.CredentialID))envelope=await removeWalletWrap(record.scope,envelope,unlocked,wrap.CredentialID);
  }
  return envelope;
}
async function trySyncUpdatedEnvelope({api,current,unlocked,authority,auth,credential,checkpoint,ensureCurrent}) {
  if(!current || current.deleted || !(current.revision > 0)) return false;
  try {
    await api.qualify();
    ensureCurrent();
    const eligible=await eligibleWalletEnvelope(current,unlocked,authority,auth);
    ensureCurrent();
    const remote=await api.put(current.scope,current.revision,eligible);
    const readback=await api.get(current.scope);
    if(readback.revision!==remote.revision||await walletEnvelopeDigest(readback.envelope)!==await walletEnvelopeDigest(eligible)) {
      return false;
    }
    await assertRemoteWalletRevision(current,readback.scope,readback.envelope,readback.revision);
    ensureCurrent();
    const synced=await saveAccountWallet(current.scope,readback.envelope,credential,{
      slot:checkpoint,expected:current,revision:readback.revision,synced:true,
    });
    clearUnlocked(synced);
    ensureCurrent();
    return true;
  } catch {
    return false;
  }
}
export async function manageAccountWallet({action,auth,credential,authority,chain,checkpoint,seed,walletName,
  ensureCurrent,confirm=false,passkey,removeCredentialId,newPassword,email,rotationClock=()=>globalThis.performance.now(),rotationPacing={},reportProgress=()=>{}}) {
  const assertionPool=createBackupAssertionPool(authority,auth);
  let rotationGuard=ensureCurrent;
  const requestPacer=action==='change-password'
    ? createBackupRequestPacer({...rotationPacing,check:()=>rotationGuard()})
    : undefined;
  const api=createBackupClient(authority,auth,chain,{assertionPool,requestPacer});
  let unlocked,saved;
  try {
    const prior=inspectAccountWallet(checkpoint);
    assertAccountRecord(prior,auth,chain);
    unlocked=await unlockWalletEnvelope(prior.scope,prior.envelope,credential);
    if(!equalSeed(unlocked.seed,seed)) throw new Error('This account does not unlock the open wallet.');
    ensureCurrent();
    if(action==='status') return (await api.list()).find(item=>sameWalletScope(item.scope,prior.scope)) ?? null;
    if(action==='refresh') {
      // A user may explicitly accept a newer authenticated server copy, never
      // silently overwrite a divergent local record.
      if(!confirm) throw new Error('Confirm retrieving the latest encrypted copy.');
      const remote=await api.get(prior.scope);
      await assertRemoteWalletRevision(prior,remote.scope,remote.envelope,remote.revision);
      const checked=await unlockWalletEnvelope(remote.scope,remote.envelope,credential);
      try{if(!equalSeed(checked.seed,seed))throw new Error('The remote wallet differs from this open wallet.');}
      finally{clearUnlocked(checked);}
      ensureCurrent();
      saved=await saveAccountWallet(prior.scope,remote.envelope,credential,{slot:checkpoint,expected:prior,revision:remote.revision,synced:true});
      ensureCurrent();
      return 'Restored the verified server revision '+remote.revision+'.';
    }
    if(action==='backup') {
      await api.qualify();
      ensureCurrent();
      if(walletName !== undefined) {
        setStoredWalletName(checkpoint,walletName);
      }
      let envelope=await eligibleWalletEnvelope(prior,unlocked,authority,auth);
      const localState=collectLocalWalletState(checkpoint);
      const hasStatePayload=walletName !== undefined || Boolean(localState.walletName)
        || localState.contactRecords.length > 0 || localState.txNotes.length > 0
        || localState.pendingGifts.length > 0 || localState.pendingSwaps.length > 0
        || localState.blockedSenders.length > 0 || Boolean(localState.passwordRecipesVault);
      if(hasStatePayload) {
        const stateBytes=buildVaseStateBundleBytes({
          checkpoint,
          walletName:localState.walletName,
          contactRecords:localState.contactRecords,
          txNotes:localState.txNotes,
          shippingProfile:localState.shippingProfile,
          pendingGifts:localState.pendingGifts,
          pendingSwaps:localState.pendingSwaps,
          blockedSenders:localState.blockedSenders,
          preferences:localState.preferences,
          passwordRecipesVault:localState.passwordRecipesVault,
        });
        envelope=await updateWalletEnvelopeState(prior.scope,envelope,unlocked,stateBytes);
      }
      ensureCurrent();
      const remote=await api.put(prior.scope,prior.revision,envelope);
      const readback=await api.get(prior.scope);
      if(readback.revision!==remote.revision||await walletEnvelopeDigest(readback.envelope)!==await walletEnvelopeDigest(envelope))throw new Error('The server backup could not be verified after upload.');
      await assertRemoteWalletRevision(prior,readback.scope,readback.envelope,readback.revision);
      ensureCurrent();
      saved=await saveAccountWallet(prior.scope,readback.envelope,credential,{slot:checkpoint,expected:prior,revision:readback.revision,synced:true});
      ensureCurrent();
      return remote.revision;
    }
    if(action==='change-password') {
      if(credential.kind!=='opaque-export'||!confirm||typeof newPassword!=='string'||newPassword.length<12) {
        throw new Error('Use your current account password and confirm a new password of at least 12 characters.');
      }
      const session=await authority.account();
      if(session.accountId!==auth.accountId||session.credentialEpoch!==auth.credentialEpoch)throw new Error('Account credentials changed. Sign in again.');
      const authenticatedAt=Date.parse(session.authenticatedAt);
      if(!Number.isFinite(authenticatedAt))throw new Error('Cannot verify the fresh account session. Sign in again.');
      // Mutation authorization expires five minutes after strong sign-in.
      // Reserve margin for activation and bound the whole action, not merely
      // the 3-minute pending-registration window. Never silently refresh into
      // a different authenticated session mid-operation.
      const age=Math.max(0,Date.now()-authenticatedAt);
      const available=Math.min(240_000,290_000-age);
      if(available<30_000)throw new Error('Authenticate again before changing your account password.');
      const totalDeadline=rotationClock()+available;
      const totalCheck=()=>{
        ensureCurrent();
        if(rotationClock()>=totalDeadline)throw new Error('Account session is nearing expiry. The current password remains active. Authenticate again.');
      };
      rotationGuard=totalCheck;
      reportProgress('Checking account wallet backups before preparing a new password…');
      await api.qualify();
      const records=await api.listAllScopes();
      const remoteSummary=records.find(item=>sameWalletScope(item.scope,prior.scope));
      if((remoteSummary?.revision??0)!==prior.revision || Boolean(remoteSummary?.deleted)!==prior.deleted) {
        throw new Error('Refresh the verified server backup before changing your account password.');
      }
      // Preflight every active wallet backup under the same account before
      // asking for a prospective credential. Every one must decrypt with the
      // current credential and match the trusted release profile. No partial
      // account activation occurs when any wallet fails this check.
      const activeCount=records.filter(item=>!item.deleted).length;
      let checkedCount=0,updatedCount=0;
      const others=[];
      const clients=new Map([[prior.scope.ProfileID,api]]);
      for(const item of records.filter(item=>!item.deleted&&!sameWalletScope(item.scope,prior.scope))) {
        totalCheck();
        assertNotPreviousTestnet(item, auth, chain);
        const otherChain=trustedOtherBackupChain(item.scope,chain);
        if(!matchWalletChain(item.scope,otherChain))throw new Error('An account wallet backup does not belong to a trusted network.');
        let otherApi=clients.get(item.scope.ProfileID);
        if(!otherApi) {
          otherApi=createBackupClient(authority,auth,otherChain,{assertionPool,requestPacer});
          await otherApi.qualify();
          clients.set(item.scope.ProfileID,otherApi);
        }
        const remote=await otherApi.get(item.scope);
        if(remote.revision!==item.revision)throw new Error('Another backup changed. Refresh before changing your password.');
        const proof=await unlockWalletEnvelope(remote.scope,remote.envelope,credential);
        clearUnlocked(proof);
        others.push({api:otherApi,remote});
        reportProgress('Verified '+(++checkedCount)+' of '+activeCount+' encrypted backups.');
      }
      if(remoteSummary&&!remoteSummary.deleted) {
        const ownRemote=await api.get(prior.scope);
        await assertRemoteWalletRevision(prior,ownRemote.scope,ownRemote.envelope,ownRemote.revision);
        if(ownRemote.revision!==prior.revision)throw new Error('Refresh the verified server backup before changing your password.');
        reportProgress('Verified '+(++checkedCount)+' of '+activeCount+' encrypted backups.');
      }
      // There are exactly two paced calls per live server backup in the
      // pending phase (CAS + readback), plus local verification and authority
      // activation. Avoid starting an impossible preparation after a slow
      // preflight or a nearly expired strong session.
      const minimumPendingBudget=activeCount*2*260+15_000;
      if(totalDeadline-rotationClock()<minimumPendingBudget) {
        throw new Error('Authenticate again before preparing the new password. Current backups and password are unchanged.');
      }
      // A pending registration does not change the account yet. Retain the
      // old wrapper and persist a tested independent candidate before activation.
      let candidate,verified,activationAttempted=false;
      try {
        const allowed=await eligibleCredentialIds(authority,auth);
        const deadline=rotationClock()+165_000;
        const rotationCheck=()=>{
          totalCheck();
          if(rotationClock()>=deadline)throw new Error('Password change preparation timed out. The current password remains active. Try again on a stable connection.');
        };
        rotationGuard=rotationCheck;
        reportProgress('Preparing the new password while retaining the current credential…');
        candidate=await authority.prepareOpaqueRegistration(newPassword,{purpose:'change'});
        rotationCheck();
        if(candidate.accountId!==auth.accountId||candidate.credentialEpoch!==auth.credentialEpoch+1)throw new Error('Account changed during password setup.');
        const nextCredential=walletCredential(candidate,'opaque-export');
        rotationCheck();
        const eligible=await eligibleWalletEnvelope(prior,unlocked,authority,auth,allowed);
        const envelope=await enrollWalletWrap(prior.scope,eligible,unlocked,nextCredential);
        rotationCheck();
        saved=await saveAccountWallet(prior.scope,envelope,credential,{slot:checkpoint,expected:prior,revision:prior.revision,synced:false,deleted:prior.deleted});
        clearUnlocked(saved); saved=null;
        // Re-read and decrypt the persisted candidate with the new wrapping
        // key. Keep the previous credential usable through every failure.
        let current=inspectAccountWallet(checkpoint);
        verified=await unlockWalletEnvelope(current.scope,current.envelope,nextCredential);
        if(!equalSeed(verified.seed,seed))throw new Error('The new password wrapper did not open the same wallet.');
        clearUnlocked(verified);verified=null;
        if(remoteSummary&&!remoteSummary.deleted) {
          rotationCheck();
          const written=await api.put(current.scope,current.revision,current.envelope);
          const readback=await api.get(current.scope);
          if(readback.revision!==written.revision)throw new Error('The remote backup changed. The current password remains active.');
          await assertRemoteWalletRevision(current,readback.scope,readback.envelope,readback.revision);
          if(await walletEnvelopeDigest(readback.envelope)!==await walletEnvelopeDigest(written.envelope))throw new Error('The backup readback differs.');
          verified=await unlockWalletEnvelope(readback.scope,readback.envelope,nextCredential);
          if(!equalSeed(verified.seed,seed))throw new Error('The new backup wrapper did not open the same wallet.');
          clearUnlocked(verified);verified=null;
          rotationCheck();
          saved=await saveAccountWallet(current.scope,readback.envelope,credential,{slot:checkpoint,expected:current,revision:readback.revision,synced:true});
          clearUnlocked(saved);saved=null;
          reportProgress('Updated and verified '+(++updatedCount)+' of '+activeCount+' encrypted backups.');
        }
        for(const {api:otherApi,remote} of others) {
          rotationCheck();
          let otherUnlocked,otherProof;
          try {
            otherUnlocked=await unlockWalletEnvelope(remote.scope,remote.envelope,credential);
            const eligible=await eligibleWalletEnvelope(remote,otherUnlocked,authority,auth,allowed);
            const next=await enrollWalletWrap(remote.scope,eligible,otherUnlocked,nextCredential);
            rotationCheck();
            const written=await otherApi.put(remote.scope,remote.revision,next);
            const readback=await otherApi.get(remote.scope);
            if(readback.revision!==written.revision||await walletEnvelopeDigest(readback.envelope)!==await walletEnvelopeDigest(next))throw new Error('Another wallet backup changed during password preparation.');
            otherProof=await unlockWalletEnvelope(remote.scope,readback.envelope,nextCredential);
            if(!equalSeed(otherProof.seed,otherUnlocked.seed))throw new Error('Another wallet backup could not be verified under the new password.');
            reportProgress('Updated and verified '+(++updatedCount)+' of '+activeCount+' encrypted backups.');
          }finally{clearUnlocked(otherUnlocked);clearUnlocked(otherProof);}
        }
        rotationCheck();
        reportProgress('All wallet backups are verified. Activating the new password…');
        activationAttempted=true;
        assertionPool.clear();
        try {await candidate.activate({recoveryAcknowledged:true});}
        catch {throw new Error('Password activation outcome is uncertain. Both wrappers are retained. Check sign-in with the new password before retrying.');}
        let confirmed;
        try {
          confirmed=await authority.loginOpaque(email,newPassword);
          if(confirmed.accountId!==candidate.accountId||confirmed.credentialId!==candidate.credentialId)throw new Error('The account did not confirm the new credential.');
          current=inspectAccountWallet(checkpoint);
          verified=await unlockWalletEnvelope(current.scope,current.envelope,walletCredential(confirmed,'opaque-export'));
          if(!equalSeed(verified.seed,seed))throw new Error('The new credential did not unlock the correct wallet.');
          ensureCurrent();
          // Old OPAQUE and revoked wrappers are kept in the prior encrypted
          // archive, not in the now-active local manifest. A later explicit
          // backup can similarly prune old remote wrappers.
          const clean=await eligibleWalletEnvelope(current,verified,authority,confirmed);
          saved=await saveAccountWallet(current.scope,clean,walletCredential(confirmed,'opaque-export'),{slot:checkpoint,expected:current,revision:current.revision,synced:false,deleted:current.deleted});
        } catch {throw new Error('The new credential activation could not be verified. Try the new password before making another change; prior encrypted backups remain.');}
        finally {clearAuthMaterial(confirmed);}
        return 'Account password changed and the new wallet wrapper verified. Previous encrypted recovery copies were retained.';
      }catch(failure){
        if(candidate&&!activationAttempted) {
          // Do not cancel a possibly already activated credential after an
          // uncertain response. Before activation cancellation releases the
          // pending authority flow without destroying either encrypted wrap.
          try{await candidate.cancel?.();}catch{/* pending flow expires server-side */}
        }
        throw failure;
      }finally{clearAuthMaterial(candidate);candidate?.dispose?.();clearUnlocked(verified);}
    }
    if(action==='enroll-passkey') {
      // Registration for sign-in is not proof of a usable PRF wallet key.
      const created=await authority.registerPasskey(passkey || 'Vase wallet');
      try {
        if(created.accountId!==auth.accountId) throw new Error('The account changed during passkey enrollment.');
        ensureCurrent();
        if(!created.prfKey && created.publicCredentialId) {
          // Registration can report PRF capability without output. Request
          // local credential verification explicitly to obtain the secret.
          created.prfKey=await authority.evaluatePasskeyPRF(created.publicCredentialId,{rpId:accountRealm()?.rpId});
        }
        if(!created.prfKey)return 'Passkey enrolled for sign-in only. Wallet unlock is not supported by this passkey.';
        const key=walletCredential(created,'webauthn-prf');
        const envelope=await enrollWalletWrap(prior.scope,prior.envelope,unlocked,key);
        ensureCurrent();
        saved=await saveAccountWallet(prior.scope,envelope,credential,{slot:checkpoint,expected:prior,revision:prior.revision,synced:false,deleted:prior.deleted,passkeyCredentials:[...prior.passkeyCredentials,{credentialId:created.credentialId,publicCredentialId:created.publicCredentialId}]});
        ensureCurrent();
        const syncedRemote=await trySyncUpdatedEnvelope({
          api,current:inspectAccountWallet(checkpoint),unlocked,authority,auth,credential,checkpoint,ensureCurrent,
        });
        ensureCurrent();
        return syncedRemote
          ? 'Passkey wallet unlock is set up and synced to your encrypted cloud backup.'
          : 'Passkey wallet unlock is set up on this browser. Update the encrypted server backup to include it.';
      }finally{clearAuthMaterial(created);}
    }
    if(action==='remove-passkey') {
      if(!confirm || !removeCredentialId) throw new Error('Confirm which passkey wallet wrapper to remove.');
      if(credential.kind==='webauthn-prf' && credential.credentialId===removeCredentialId) throw new Error('Sign in with your account password or another enrolled passkey to remove this wrapper.');
      const envelope=await removeWalletWrap(prior.scope,prior.envelope,unlocked,removeCredentialId);
      ensureCurrent();
      saved=await saveAccountWallet(prior.scope,envelope,credential,{slot:checkpoint,expected:prior,revision:prior.revision,synced:false,deleted:prior.deleted});
      ensureCurrent();
      const syncedRemote=await trySyncUpdatedEnvelope({
        api,current:inspectAccountWallet(checkpoint),unlocked,authority,auth,credential,checkpoint,ensureCurrent,
      });
      ensureCurrent();
      return syncedRemote
        ? 'Passkey removed from this wallet and synced to your encrypted cloud backup.'
        : 'Passkey removed locally. Update your backup and remove the account passkey in account settings if needed.';
    }
    if(action==='delete-backup') {
      if(!confirm) throw new Error('Confirm deletion of the encrypted server backup.');
      ensureCurrent();
      const remote=await api.delete(prior.scope,prior.revision);
      // Preserve local ciphertext and tombstone revision; deletion does not
      // erase an already unlocked wallet. Future backup starts from this CAS.
      ensureCurrent();
      saved=await saveAccountWallet(prior.scope,prior.envelope,credential,{slot:checkpoint,expected:prior,revision:remote.revision,synced:true,deleted:true});
      ensureCurrent();
      return remote.revision;
    }
    throw new Error('Unknown account backup action.');
  }catch(error){throw formatAccountWalletUnlockError(error,credential?.kind);}
  finally{assertionPool.clear();clearUnlocked(unlocked);clearUnlocked(saved);}
}

export async function restoreExtensionAccountWallet({
  session, credential, chain, checkpoint, serverOrigin, fetchImpl = globalThis.fetch,
}) {
  if (!session?.token || !session?.accountId) {
    throw new Error('Sign in with your Lotus account first.');
  }
  if (!credential?.secret || !(credential.secret instanceof Uint8Array)) {
    throw new Error('Sign in with your Lotus account password or passkey to unlock your wallet.');
  }
  const authority = {
    async account() { return session; },
    async assertion() { return session; },
  };
  const api = createBackupClient(authority, session, chain, { serverOrigin, fetchImpl });
  try {
    const prior = inspectAccountWallet(checkpoint);
    if (prior && prior.scope?.AccountID === session.accountId && matchWalletChain(prior.scope, chain)) {
      try {
        const opened = await unlockAccountWallet(checkpoint, credential, prior);
        return { ...opened, notice: 'Unlocked your Lotus account wallet.' };
      } catch {
        // Fall through to fetch the latest encrypted cloud backup.
      }
    }
    await api.qualify();
    const activeBackups = (await api.list()).filter(item => !item.deleted);
    if (activeBackups.length) {
      const latest = activeBackups.reduce((best, item) => (item.revision > best.revision ? item : best), activeBackups[0]);
      const remote = await api.get(latest.scope);
      const opened = await saveAccountWallet(remote.scope, remote.envelope, credential, {
        slot: checkpoint,
        expected: prior,
        revision: remote.revision,
        synced: true,
      });
      return { ...opened, notice: 'Restored your Lotus account wallet.' };
    }
    const otherActive = (await api.listAllScopes()).filter(item => !item.deleted && !matchWalletChain(item.scope, chain));
    if (otherActive.length) {
      const source = otherActive.reduce((best, item) => (item.revision > best.revision ? item : best), otherActive[0]);
      const sourceChain = {
        ProfileID: source.scope.ProfileID,
        ChainID: source.scope.ChainID,
        Genesis: source.scope.Genesis,
        Checkpoint: source.scope.Checkpoint,
      };
      const sourceApi = createBackupClient(authority, session, sourceChain, { serverOrigin, fetchImpl });
      try {
        const remote = await sourceApi.get(source.scope);
        const unlocked = await unlockWalletEnvelope(remote.scope, remote.envelope, credential);
        try {
          const walletId = await deriveAccountWalletId(unlocked.seed, chain);
          const targetScope = { AccountID: session.accountId, WalletID: walletId, ...chain };
          const envelope = await createWalletEnvelope(targetScope, unlocked.seed, credential);
          const opened = await saveAccountWallet(targetScope, envelope, credential, {
            slot: checkpoint,
            expected: prior,
            revision: 0,
            synced: false,
          });
          return { ...opened, notice: 'Restored your Lotus account wallet from your existing backup.' };
        } finally {
          clearUnlocked(unlocked);
        }
      } finally {
        sourceApi.close();
      }
    }
    throw new Error('No encrypted cloud wallet backup was found for this Lotus account.');
  } catch (error) {
    throw formatAccountWalletUnlockError(error, credential?.kind);
  } finally {
    api.close();
    credential.secret.fill(0);
  }
}
