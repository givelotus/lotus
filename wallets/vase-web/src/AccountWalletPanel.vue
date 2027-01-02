<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { clearAuthMaterial, newAccountClient, inspectCloudWallets, walletCredential, shortWalletAddress } from './account-wallet-flow.js';
import { getStoredWalletName } from './device-pairing.js';
import { resetTestnetBackupMessage } from './account-backup-network.js';
import { inspectRecoveryInput } from './recovery-code.js';
import { UiPasswordStrength, UiSelect, UiSwitch } from '@givelotus/ui';
import { PASSWORD_STRENGTH_PROPS } from './password-strength-labels.js';
import { supportsPasskey } from '../../../sdk/typescript/lotus-account/index.mjs';

const props=defineProps({record:Object,chain:Object,checkpoint:String,unlocked:Boolean,legacy:Boolean,previous:Boolean,busy:Boolean,perform:Function,startExpanded:Boolean,hideHeading:Boolean,signupOnly:Boolean,initialEnrollToken:String,session:Object,initialBackups:Array});
const emit=defineEmits(['busy-change','signout','close','switch-signin','authenticated','backups-updated']);
const expanded=ref(Boolean(props.record || props.startExpanded || props.signupOnly));
const email=ref('');
const password=ref('');
const forgotPasswordMode=ref(false);
const resetLinkSent=ref(false);
const signupStep=ref('email');
const signupTokenInput=ref('');
const enrollToken=ref('');
const enrollEmail=ref('');
const signupPassword=ref('');
const signupUpdates=ref(true);
const signupConfirm=ref('');
const legacyPassword=ref('');
const recoveryCode=ref('');
const recovering=ref(false);
const refreshingLocked=ref(false);
const confirmPrevious=ref(false);
const confirmRemoteRecovery=ref(false);
const confirmUnreadableReplacement=ref(false);
const confirmRefresh=ref(false);
const label=ref('');
const confirmDelete=ref(false);
const walletNameInput=ref('');
const newWalletName=ref('');
const confirmCreateNamed=ref(false);
const switchTargetId=ref('');
const confirmSwitchWallet=ref(false);
const confirmation=ref('');
const newPassword=ref('');
const newPasswordConfirmation=ref('');
const confirmPasswordChange=ref(false);
const selected=ref('');
const removeCredentialId=ref('');
const error=ref('');
const status=ref('');
const pending=ref(false);
const auth=shallowRef(null);
const usingSharedSession=ref(false);
const signedInAccount=shallowRef(null);
const backups=shallowRef([]);
const previousTestnetBackup=ref(false);
const freshPassword=ref(true);
const accountSettingsLoaded=ref(false);
const accountPasskeys=shallowRef([]);
const accountSessions=shallowRef([]);
const selectedSession=ref('');
const selectedCredential=ref('');
const confirmSecurityChange=ref(false);
const walletKeyAvailable=computed(()=>!!auth.value&&(freshPassword.value?auth.value.exportKey instanceof Uint8Array:auth.value.prfKey instanceof Uint8Array));
let authority;
function accountClient(){return authority??=newAccountClient();}
let operation=0,timer;
const DEFAULT_WALLET_NAME='Default';
const localWallet=computed(()=>Boolean(props.record));
const availableBackups=computed(()=>backups.value.filter(row=>!row.deleted));
const currentWalletId=computed(()=>props.record?.scope?.WalletID || '');
const currentWalletName=computed(()=>{
  const local = getStoredWalletName(props.checkpoint);
  if (local) return local;
  const match = availableBackups.value.find(row => row.scope.WalletID === currentWalletId.value);
  return match?.walletName || shortWalletAddress(match?.defaultAddress) || DEFAULT_WALLET_NAME;
});
function walletTitle(item) {
  const name = typeof item?.walletName === 'string' ? item.walletName.trim() : '';
  return name || shortWalletAddress(item?.defaultAddress) || DEFAULT_WALLET_NAME;
}
function walletSubtitle(item) {
  const shortAddr = shortWalletAddress(item?.defaultAddress);
  const name = typeof item?.walletName === 'string' ? item.walletName.trim() : '';
  const parts = [];
  if (name && shortAddr) parts.push(shortAddr);
  else if (!shortAddr && item?.scope?.WalletID) parts.push(item.scope.WalletID.slice(0, 8));
  parts.push(`rev ${item.revision}`);
  if (item?.paymentCode) parts.push('Pay code');
  return parts.join(' · ');
}
function walletDisplayName(item) {
  const name = typeof item?.walletName === 'string' ? item.walletName.trim() : '';
  const shortAddr = shortWalletAddress(item?.defaultAddress);
  if (name && shortAddr) return `${name} (${shortAddr})`;
  if (shortAddr) return shortAddr;
  const shortId = item?.scope?.WalletID ? item.scope.WalletID.slice(0, 8) : '';
  return shortId ? `${name || DEFAULT_WALLET_NAME} (${shortId})` : (name || DEFAULT_WALLET_NAME);
}
const selectedBackup=computed(()=>(recovering.value?backups.value:availableBackups.value).find(row=>row.scope.WalletID===selected.value));
const switchTargetBackup=computed(()=>availableBackups.value.find(row=>row.scope.WalletID===switchTargetId.value));
const localWraps=computed(()=>props.record?.envelope?.Wraps?.filter(w=>w.Kind==='webauthn-prf') || []);
const restoreBackupOptions=computed(()=>availableBackups.value.map(item=>({value:item.scope.WalletID,label:`${walletDisplayName(item)} · revision ${item.revision}`})));
const recoverBackupOptions=computed(()=>backups.value.map(item=>({value:item.scope.WalletID,label:`${walletDisplayName(item)} · revision ${item.revision}${item.deleted?' · deleted backup':''}`})));
const localWrapOptions=computed(()=>localWraps.value.map(wrap=>({value:wrap.CredentialID,label:`Passkey ${wrap.CredentialID.slice(0,8)}`})));
function formatSessionDate(iso) {
  if (!iso) return 'unknown';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return String(iso);
  return new Date(parsed).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
const sessionOptions=computed(()=>accountSessions.value.map(session=>({value:session.sessionId,label:`${session.current ? 'This browser' : 'Other session'} · signed in ${formatSessionDate(session.authenticatedAt)} · expires ${formatSessionDate(session.expiresAt)}`})));
const passkeyOptions=computed(()=>accountPasskeys.value.map(key=>({value:key.credentialId,label:`${key.label||'Passkey'} · ${key.credentialId.slice(0,8)}`})));
const recoveryStatus=computed(()=>inspectRecoveryInput(recoveryCode.value, props.checkpoint ?? ''));
const canPasskey=supportsPasskey();

function clearCredentials() {
  clearTimeout(timer);
  if (!usingSharedSession.value) {
    clearAuthMaterial(auth.value);
  }
  usingSharedSession.value=false;
  auth.value=null;
  previousTestnetBackup.value=false;
  password.value=legacyPassword.value=recoveryCode.value=newPassword.value=newPasswordConfirmation.value=signupPassword.value=signupConfirm.value='';
  confirmPasswordChange.value=false;
  confirmDelete.value=confirmRefresh.value=confirmPrevious.value=false;
  confirmRemoteRecovery.value=confirmUnreadableReplacement.value=false;
  confirmCreateNamed.value=confirmSwitchWallet.value=false;
  switchTargetId.value='';
  newWalletName.value='';
  confirmation.value='';
  accountSettingsLoaded.value=false;
  accountPasskeys.value=[];accountSessions.value=[];
  selectedSession.value=selectedCredential.value='';
  confirmSecurityChange.value=false;
}
function expire() {
  if (pending.value) {timer=setTimeout(expire,1000);return;}
  clearCredentials();
  status.value='Sign in again to manage encrypted backups.';
}
function dispose() {
  operation++;
  clearCredentials();
  selected.value='';
  backups.value=[];
}
async function loadSignedInAccount() {
  if (props.signupOnly) return;
  try {
    const session = await accountClient().account();
    signedInAccount.value = session;
    if (session?.email && !email.value) {
      email.value = session.email;
    }
  } catch {
    signedInAccount.value = null;
  }
}

function showError(failure) {
  const code=failure?.data?.code;
  const serverMessage=typeof failure?.data?.error==='string' ? failure.data.error.trim() : '';
  const statusCode=failure?.statusCode ?? failure?.status;
  if(statusCode===429) error.value=serverMessage || 'The Lotus account service is temporarily rate limited. Wait before trying again.';
  else if(code==='AUTHENTICATION_FAILED') error.value=serverMessage || 'Could not sign in. Check your Lotus account credentials.';
  else if(code==='ACCOUNT_UNAVAILABLE') error.value=serverMessage || 'The Lotus account service is unavailable.';
  else if(code?.startsWith('PASSKEY_')) error.value=serverMessage || 'Could not use this passkey. Use your Lotus account password or recovery code.';
  else if(serverMessage) error.value=serverMessage;
  else if(statusCode===404) error.value='This Lotus account feature is not available on the server yet.';
  else if(statusCode===401 || statusCode===403) error.value='Could not authorize this Lotus account request. Sign in again.';
  else error.value=failure instanceof Error ? failure.message : 'Could not complete the wallet action.';
}
let activeBusyOwner;
function releaseBusy(owner) {
  if(!owner || activeBusyOwner!==owner)return;
  activeBusyOwner=undefined;
  emit('busy-change',{owner,busy:false});
}
async function run(action) {
  if(pending.value || props.busy)return;
  const current=++operation;
  const owner=Symbol('account-action');
  activeBusyOwner=owner;
  pending.value=true;
  emit('busy-change',{owner,busy:true});
  error.value=status.value='';
  try{await action(()=>{if(current!==operation)throw new Error('The wallet action was cancelled.');},owner);}
  catch(failure){if(current===operation)showError(failure);}
  finally {if(activeBusyOwner===owner){pending.value=false;releaseBusy(owner);}}
}
function getCredential() {
  if(usingSharedSession.value && props.session?.credential) return props.session.credential;
  if(!auth.value) throw new Error('Sign in again.');
  return walletCredential(auth.value,freshPassword.value?'opaque-export':'webauthn-prf');
}
function hydrateSharedSession() {
  if (!props.unlocked || !props.session?.auth || !props.session?.authority || !props.session?.credential) return;
  if (auth.value && !usingSharedSession.value) return;
  clearTimeout(timer);
  authority = props.session.authority;
  freshPassword.value = Boolean(props.session.freshPassword);
  auth.value = props.session.auth;
  usingSharedSession.value = true;
  if (Array.isArray(props.initialBackups) && props.initialBackups.length) {
    backups.value = props.initialBackups;
  }
  const activeMatch = backups.value.find(row => row.scope?.WalletID === props.record?.scope?.WalletID);
  if (!walletNameInput.value) {
    walletNameInput.value = getStoredWalletName(props.checkpoint) || activeMatch?.walletName || DEFAULT_WALLET_NAME;
  }
  if (props.record && props.chain && !backups.value.length) {
    void inspectCloudWallets(authority, auth.value, props.chain, { credential: props.session.credential })
      .then((found) => {
        if (!usingSharedSession.value) return;
        backups.value = found.backups;
        previousTestnetBackup.value = found.previousTestnet;
        emit('backups-updated', found.backups.filter(row => !row.deleted));
        const match = found.backups.find(row => row.scope?.WalletID === props.record?.scope?.WalletID);
        if (match?.walletName && (!getStoredWalletName(props.checkpoint) || walletNameInput.value === DEFAULT_WALLET_NAME)) {
          walletNameInput.value = match.walletName;
        }
      })
      .catch(() => {});
  }
}
function authenticate(method) {
  return run(async(check,busyOwner)=>{
    clearCredentialsExceptPassword();
    const pwd=password.value;
    password.value='';
    let result;
    try {
      const client=accountClient();
      result=method==='password'?await client.loginOpaque(email.value,pwd)
        :await client.loginPasskey();
      check();
      freshPassword.value=method!=='passkey';
      auth.value=result;result=undefined;
      timer=setTimeout(expire,120_000);
      void loadSignedInAccount();
      emit('authenticated',{authority:client,auth:auth.value});
      if(recovering.value && method==='passkey') throw new Error('Use your Lotus account password for recovery.');
      if(!walletKeyAvailable.value) {
        status.value='Your account is signed in, but this passkey does not provide a wallet unlock key. Account settings remain available. Use your account password or recovery code to open the wallet.';
      } else if(props.previous && !props.unlocked) {
        status.value='Verify your credentials against the encrypted previous copy before restoring it.';
      } else if(refreshingLocked.value && !props.unlocked && localWallet.value) {
        status.value='Choose to retrieve and verify the latest encrypted server copy of this wallet.';
      } else if(localWallet.value && !props.unlocked && !recovering.value) {
        await props.perform('unlock',{auth:auth.value,authority,credential:getCredential(),check,busyOwner});
        dispose();
      } else if(!props.unlocked && localWallet.value && recovering.value) {
        status.value='Enter the private recovery code or required number of shares for this wallet. It will be verified and encrypted locally.';
      } else if(!props.unlocked) {
        const found=await inspectCloudWallets(authority,auth.value,props.chain,{credential:getCredential()});
        check();
        backups.value=found.backups;
        previousTestnetBackup.value=found.previousTestnet;
        selected.value=(recovering.value?backups.value:availableBackups.value)[0]?.scope.WalletID || '';
        if (!recovering.value && !previousTestnetBackup.value && !props.legacy) {
          if (!availableBackups.value.length && freshPassword.value) {
            await props.perform('create', { auth: auth.value, authority, credential: getCredential(), check, busyOwner });
            check();
            dispose();
          } else if (availableBackups.value.length === 1) {
            await props.perform('restore', {
              auth: auth.value,
              authority,
              credential: getCredential(),
              selected: availableBackups.value[0],
              check,
              busyOwner,
            });
            check();
            dispose();
          } else {
            status.value = availableBackups.value.length
              ? 'Choose the encrypted wallet you want to open.'
              : 'No encrypted backups exist on this network.';
          }
        } else {
          status.value=(recovering.value?backups.value:availableBackups.value).length
            ? 'Choose the encrypted wallet you want to restore.'
            : previousTestnetBackup.value ? '' : 'No encrypted backups exist on this network.';
        }
      } else if(localWallet.value) {
        const [record, found] = await Promise.all([
          props.perform('status',{auth:auth.value,authority,credential:getCredential(),check,busyOwner}),
          inspectCloudWallets(authority,auth.value,props.chain,{credential:getCredential()}).catch(()=>({backups:[],previousTestnet:false})),
        ]);
        check();
        backups.value=found.backups;
        previousTestnetBackup.value=found.previousTestnet;
        emit('backups-updated', found.backups.filter(row => !row.deleted));
        const activeMatch = found.backups.find(row => row.scope.WalletID === props.record?.scope?.WalletID);
        walletNameInput.value = getStoredWalletName(props.checkpoint) || activeMatch?.walletName || DEFAULT_WALLET_NAME;
        status.value=record?.deleted?'The server backup has been deleted.'
          : record?'Server backup revision '+record.revision+'.':'No server backup has been created.';
      } else status.value='You’re signed in. You can now connect the open wallet to your account.';
    }catch(failure){clearCredentials();throw failure;}
    finally{clearAuthMaterial(result);}
  });
}
function clearCredentialsExceptPassword() {
  const pwd=password.value;
  clearCredentials();
  password.value=pwd;
}
function offlineUnlock(mapping) {
  return run(async(check,busyOwner)=>{
    await props.perform('offline-passkey',{authority:accountClient(),mapping,check,busyOwner});
    dispose();
  });
}
function action(name) {
  return run(async(check,busyOwner)=>{
    const args={auth:auth.value,authority,credential:getCredential(),check,busyOwner,
      selected:name==='switch-wallet'?switchTargetBackup.value:selectedBackup.value,
      walletName:name==='create-named'?newWalletName.value:name==='backup'?walletNameInput.value:undefined,
      legacyPassword:legacyPassword.value,recoveryCode:recoveryCode.value,
      confirm:name==='recover-account-server'?confirmRemoteRecovery.value:name==='backup'?true:name==='delete-backup'?confirmDelete.value:name==='switch-wallet'?confirmSwitchWallet.value:name==='create-named'?(localWallet.value?confirmCreateNamed.value:true):['refresh','restore-current'].includes(name)?confirmRefresh.value:name==='recover-previous'?confirmPrevious.value:name==='change-password'?confirmPasswordChange.value:confirmation.value==='REMOVE',
      allowUnreadableReplacement:confirmUnreadableReplacement.value,
      email:email.value,newPassword:newPassword.value,reportProgress:text=>{check();status.value=text;},
      passkey:label.value,removeCredentialId:removeCredentialId.value};
    legacyPassword.value=recoveryCode.value=newPassword.value=newPasswordConfirmation.value='';
    try {
      const result=await props.perform(name,args);
      check();
      if(['create','restore','migrate','recover-account','recover-account-server','restore-current','recover-previous','switch-wallet','create-named'].includes(name)) {
        dispose();
      } else {
        status.value=name==='backup'? 'Encrypted backup verified (revision '+result+').'
          :name==='delete-backup'?'Server backup deleted. Your local wallet remains available.':String(result);
        if (name === 'backup') {
          void loadSignedInAccount();
          try {
            const found = await inspectCloudWallets(authority, auth.value, props.chain, { credential: getCredential() });
            check();
            backups.value = found.backups;
            emit('backups-updated', found.backups.filter(row => !row.deleted));
          } catch {
            // Non-fatal: keep the backup confirmation visible even if list refresh fails.
          }
        } else {
          // Credential management and destructive mutations require a fresh login
          // for the next action, particularly after credential registration.
          clearCredentials();
        }
      }
    }catch(failure){clearCredentials();throw failure;}
  });
}
async function switchAccount() {
  await run(async(check)=>{
    clearCredentials();
    signedInAccount.value=null;
    email.value='';
    selected.value='';backups.value=[];
    await accountClient().logout();
    check();
    expanded.value=localWallet.value;
    status.value='Signed out of the Lotus account in this browser.';
    emit('signout');
  });
}
function toggleRefreshLocked() {
  dispose();
  refreshingLocked.value=!refreshingLocked.value;
  recovering.value=false;
  error.value=status.value='';
}
function toggleRecovery() {
  dispose();
  recovering.value=!recovering.value;
  refreshingLocked.value=false;
  error.value=status.value='';
}
async function checkAccountIdentity() {
  const actual=await accountClient().account();
  if(!auth.value||actual.accountId!==auth.value.accountId||actual.credentialEpoch!==auth.value.credentialEpoch)throw new Error('Account credentials changed. Sign in again.');
}
function refreshSecuritySettings() {
  return run(async(check)=>{
    await checkAccountIdentity();
    const [passkeys,sessions]=await Promise.all([accountClient().listPasskeys(),accountClient().listSessions()]);
    check();
    accountPasskeys.value=passkeys;
    accountSessions.value=sessions;
    accountSettingsLoaded.value=true;
    confirmSecurityChange.value=false;
  });
}
function changeSecuritySettings(action) {
  return run(async(check)=>{
    if(!confirmSecurityChange.value)throw new Error('Confirm the account security change first.');
    await checkAccountIdentity();
    if(action==='session') {
      if(!accountSessions.value.some(row=>row.sessionId===selectedSession.value))throw new Error('Choose a current account session.');
      const result=await accountClient().revokeSession(selectedSession.value);
      check();
      if(result.status!==true)throw new Error('Session revocation could not be verified.');
      status.value='Account session revoked.';
      clearCredentials();
      if(result.current)emit('signout');
    } else if(action==='passkey') {
      if(!accountPasskeys.value.some(row=>row.credentialId===selectedCredential.value))throw new Error('Choose an account passkey.');
      await accountClient().removePasskey(selectedCredential.value);
      check();
      status.value='Account passkey removed. Previously copied local wallet material cannot be erased remotely. Sign in again to manage the local wrapper and backup.';
      clearCredentials();
    }
  });
}
function enrollAccountPasskey() {
  return run(async(check)=>{
    await checkAccountIdentity();
    const created=await accountClient().registerPasskey(label.value||'Vase account');
    try {
      check();
      if(created.accountId!==auth.value.accountId)throw new Error('The account changed during passkey enrollment.');
      status.value='Account passkey enrolled. It does not yet unlock this wallet; unlock your wallet and enroll a compatible wallet wrapper if desired.';
      clearCredentials();
    }finally{clearAuthMaterial(created);}
  });
}
function extractEnrollmentToken(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^[A-Za-z0-9_-]{43}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
    const fromHash = hashParams.get('enroll');
    if (fromHash && /^[A-Za-z0-9_-]{43}$/.test(fromHash)) return fromHash;
    const fromQuery = parsed.searchParams.get('enroll');
    if (fromQuery && /^[A-Za-z0-9_-]{43}$/.test(fromQuery)) return fromQuery;
  } catch {
    // Ignore malformed URLs and fall back to regex extraction.
  }
  const match = trimmed.match(/(?:^|[#?&])enroll=([A-Za-z0-9_-]{43})(?:$|[&#])/);
  return match ? match[1] : '';
}
function requestAccountPasswordReset() {
  return run(async (check) => {
    const trimmed = email.value.trim();
    if (!trimmed) throw new Error('Enter your email address.');
    await accountClient().requestPasswordReset(trimmed);
    check();
    resetLinkSent.value = true;
    status.value = 'If this email belongs to a verified account, check your inbox for a password reset link.';
  });
}
function startAccountSignup() {
  return run(async (check) => {
    const trimmed = email.value.trim();
    if (!trimmed) throw new Error('Enter your email address.');
    await accountClient().startEnrollment(trimmed);
    check();
    signupStep.value = 'verify';
    status.value = 'Verification link sent. Check your email and paste the link or code below to finish creating your Lotus account.';
  });
}
function verifyEnrollmentToken(explicitToken) {
  return run(async (check) => {
    const token = extractEnrollmentToken(explicitToken ?? signupTokenInput.value);
    if (!token) throw new Error('Paste the full verification link or 43-character code from your email.');
    const details = await accountClient().enrollmentDetails(token);
    check();
    enrollToken.value = token;
    enrollEmail.value = details.email;
    signupTokenInput.value = '';
    signupStep.value = 'password';
    status.value = '';
  });
}
function finishAccountSignup() {
  return run(async (check, busyOwner) => {
    if (!enrollToken.value) throw new Error('Verify your email link first.');
    if (signupPassword.value.length < 12) throw new Error('Choose a password with at least 12 characters.');
    if (signupPassword.value !== signupConfirm.value) throw new Error('Passwords do not match.');
    const client = accountClient();
    const created = await client.registerOpaque(signupPassword.value, {
      purpose: 'enroll', token: enrollToken.value, lotusUpdates: signupUpdates.value,
    });
    try {
      check();
      await props.perform('create', {
        auth: created,
        authority: client,
        credential: walletCredential(created, 'opaque-export'),
        check,
        busyOwner,
      });
      check();
      enrollToken.value = '';
      enrollEmail.value = '';
      signupStep.value = 'email';
      dispose();
    } finally {
      clearAuthMaterial(created);
    }
  });
}
watch(() => props.initialEnrollToken, (next) => {
  if (props.signupOnly && next && next !== enrollToken.value) {
    void verifyEnrollmentToken(next);
  }
}, { immediate: true });
function cancel() {
  if(pending.value)return;
  dispose();
  expanded.value=localWallet.value;
  status.value='';
  if (props.startExpanded) emit('close');
}
watch(()=>props.unlocked,(next)=>{
  dispose();
  if (next) {
    void loadSignedInAccount();
    hydrateSharedSession();
  }
});
watch(() => props.session, (next) => {
  if (next && props.unlocked) {
    hydrateSharedSession();
  } else if (!next && usingSharedSession.value) {
    clearCredentials();
  }
});
watch(() => props.initialBackups, (next) => {
  if (usingSharedSession.value && Array.isArray(next) && next.length) {
    backups.value = next;
    const match = next.find(row => row.scope?.WalletID === props.record?.scope?.WalletID);
    if (match?.walletName && !getStoredWalletName(props.checkpoint)) {
      walletNameInput.value = match.walletName;
    }
  }
});
onMounted(()=>{
  if (props.unlocked) {
    void loadSignedInAccount();
    hydrateSharedSession();
  }
});
onBeforeUnmount(()=>{dispose();releaseBusy(activeBusyOwner);});
</script>
<template>
  <section class="wallet-setting account-wallet-panel" :class="{ 'is-standalone': hideHeading || signupOnly }" :aria-labelledby="(hideHeading || signupOnly) ? undefined : 'lotus-account-heading'">
    <h2 v-if="!hideHeading && !signupOnly" id="lotus-account-heading">Lotus account and wallet backups</h2>
    <template v-if="signupOnly">
      <p class="muted">Encrypted cloud backup &amp; multi-device sync. Your encryption keys stay on your device — free, no membership required.</p>
      <form v-if="signupStep === 'email'" method="post" name="lotus-account-signup-email" @submit.prevent="startAccountSignup" autocomplete="on">
        <div class="field">
          <label for="lotus-signup-email">Email address</label>
          <input id="lotus-signup-email" v-model="email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" :disabled="pending||busy">
        </div>
        <div class="actions account-signin-actions">
          <button type="submit" data-testid="lotus-signup-send" :disabled="pending||busy">Send verification link</button>
        </div>
        <div class="signup-inline-links">
          <button type="button" class="text-button" :disabled="pending||busy" @click="signupStep = 'verify'; error = ''; status = ''">Have a verification link?</button>
          <button type="button" class="text-button" :disabled="pending||busy" @click="emit('switch-signin')">Already have an account? Sign in</button>
        </div>
      </form>
      <form v-else-if="signupStep === 'verify'" name="lotus-account-signup-verify" @submit.prevent="verifyEnrollmentToken()" autocomplete="off">
        <div class="field">
          <label for="lotus-signup-token">Verification link or code</label>
          <input id="lotus-signup-token" v-model="signupTokenInput" data-testid="lotus-signup-token" type="text" required autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" placeholder="Paste the link or code from your email" :disabled="pending||busy">
        </div>
        <div class="actions account-signin-actions">
          <button type="submit" data-testid="lotus-signup-verify-btn" :disabled="pending||busy">Continue</button>
        </div>
        <div class="signup-inline-links">
          <button type="button" class="text-button" :disabled="pending||busy" @click="signupStep = 'email'; error = ''; status = ''">Use a different email</button>
          <button type="button" class="text-button" :disabled="pending||busy" @click="emit('switch-signin')">Sign in instead</button>
        </div>
      </form>
      <form v-else method="post" name="lotus-account-signup-password" @submit.prevent="finishAccountSignup" autocomplete="on">
        <div class="field">
          <label for="lotus-signup-verified-email">Lotus account email</label>
          <input id="lotus-signup-verified-email" data-testid="lotus-signup-verified-email" type="email" name="username" :value="enrollEmail" autocomplete="username" readonly class="readonly-email-input">
        </div>
        <div class="field">
          <label for="lotus-signup-password">Lotus account password</label>
          <input id="lotus-signup-password" v-model="signupPassword" name="new-password" type="password" required minlength="12" passwordrules="minlength: 12; required: lower; required: upper; required: digit;" autocomplete="new-password" :disabled="pending||busy" @change="signupPassword = $event.target.value">
          <UiPasswordStrength v-bind="PASSWORD_STRENGTH_PROPS" :password="signupPassword" data-testid="password-strength-meter" />
        </div>
        <div class="field">
          <div class="field-label-row">
            <label for="lotus-signup-confirm">Confirm password</label>
            <span
              v-if="signupConfirm.length > 0"
              class="pw-match"
              :class="signupPassword === signupConfirm ? 'is-match' : 'is-mismatch'"
              data-testid="signup-password-match-status"
            >{{ signupPassword === signupConfirm ? '✓ Passwords match' : 'Passwords don’t match' }}</span>
          </div>
          <input id="lotus-signup-confirm" v-model="signupConfirm" name="confirm-new-password" type="password" required minlength="12" passwordrules="minlength: 12; required: lower; required: upper; required: digit;" autocomplete="new-password" :disabled="pending||busy" @change="signupConfirm = $event.target.value">
        </div>
        <UiSwitch v-model="signupUpdates" :disabled="pending||busy" label="Send me Lotus Updates" description="Release news and ways to take part, by email. You can turn it off anytime." data-testid="lotus-signup-updates" />
        <div class="actions account-signin-actions">
          <button type="submit" data-testid="lotus-signup-finish" :disabled="pending||busy||signupPassword.length<12||signupPassword!==signupConfirm">Create Lotus account &amp; wallet</button>
        </div>
      </form>
      <p v-if="pending" role="status">Working…</p>
      <p v-if="status" role="status" data-testid="lotus-wallet-status">{{status}}</p>
      <p v-if="error" role="alert" class="error">{{error}}</p>
    </template>
    <template v-else>
    <p v-if="!hideHeading" class="muted">Recover the wallet on another device with an encrypted account backup. Your encryption keys stay on your device. A paid membership is not required.</p>
    <button v-if="!expanded" type="button" data-testid="lotus-account-open" class="secondary" :disabled="busy"
      @click="expanded=true;error='';status=''">Use Lotus account</button>
    <template v-else>
      <div v-if="unlocked && signedInAccount?.email" class="account-signed-in-card" data-testid="lotus-signed-in-email">
        <span class="account-signed-in-dot" aria-hidden="true"></span>
        <span>Signed in as <strong>{{ signedInAccount.email }}</strong></span>
      </div>
      <p v-if="record && unlocked" class="small muted" data-testid="lotus-wallet-record">
        Wallet “{{ currentWalletName }}” is connected to a Lotus account. Local revision: {{ record.revision }}.
      </p>
      <p v-if="unlocked && signedInAccount?.email && !auth && !forgotPasswordMode" class="small muted">Re-enter your password or passkey to manage encrypted backups, passkeys, or sessions.</p>
      <form v-if="!auth && forgotPasswordMode" method="post" name="lotus-account-password-reset" @submit.prevent="requestAccountPasswordReset" autocomplete="on">
        <p class="recovery-status is-invalid reset-warning-box" role="note" data-testid="lotus-account-reset-warning">
          Resetting your password (instead of changing it while signed in) cannot decrypt your existing cloud wallet backup. Your wallet will be lost unless you have your Recovery Code or Recovery Shares.
        </p>
        <div class="field">
          <label for="lotus-reset-email">Lotus account email</label>
          <input id="lotus-reset-email" v-model="email" name="username" type="email" required autocomplete="username" placeholder="you@example.com" :disabled="pending||busy">
        </div>
        <div class="actions account-signin-actions">
          <button type="submit" data-testid="lotus-account-reset-submit" :disabled="pending||busy">{{ resetLinkSent ? 'Send reset link again' : 'Send password reset link' }}</button>
          <button type="button" class="secondary" :disabled="pending||busy" @click="forgotPasswordMode=false; resetLinkSent=false; error=''; status=''">Back to sign in</button>
        </div>
      </form>
      <form v-else-if="!auth" method="post" name="lotus-account-signin" @submit.prevent="authenticate('password')" autocomplete="on">
        <div class="field">
          <label for="lotus-wallet-email">Lotus account email</label>
          <input id="lotus-wallet-email" v-model="email" name="username" type="email" required autocomplete="username" placeholder="you@example.com" :disabled="pending||busy">
        </div>
        <div class="field">
          <div class="field-label-row">
            <label for="lotus-wallet-account-password">Lotus account password</label>
            <button type="button" class="text-button inline-forgot-btn" data-testid="lotus-account-forgot-password" :disabled="pending||busy" @click="forgotPasswordMode=true; resetLinkSent=false; error=''; status=''">Forgot password?</button>
          </div>
          <input id="lotus-wallet-account-password" v-model="password" name="password" type="password" required autocomplete="current-password" :disabled="pending||busy">
        </div>
        <div class="actions account-signin-actions">
          <button type="submit" data-testid="lotus-account-sign-in" :disabled="pending||busy">{{ unlocked && signedInAccount?.email ? 'Verify & manage account' : (hideHeading && !record ? 'Sign in with Lotus account' : 'Sign in to Lotus') }}</button>
          <button v-if="canPasskey" type="button" class="secondary" :disabled="pending||busy" data-testid="lotus-wallet-passkey-unlock" @click="authenticate('passkey')">{{ unlocked && signedInAccount?.email ? 'Verify with passkey' : 'Sign in with passkey' }}</button>
        </div>
        <template v-if="!unlocked && record && canPasskey && !previous && !refreshingLocked && !recovering && record.passkeyCredentials.length">
          <p class="small muted">Use a locally enrolled wallet passkey without signing in to Lotus. This only opens the encrypted local key and cannot authorize account backup actions.</p>
          <button v-for="(mapping,index) in record.passkeyCredentials" :key="mapping.credentialId" type="button" class="secondary"
            :disabled="pending||busy" @click="offlineUnlock(mapping)">Unlock locally with passkey {{index+1}}</button>
        </template>
        <p v-if="!hideHeading && !signedInAccount?.email" class="small muted">New to Lotus? <a href="https://lotus.net/citizens/" target="_blank" rel="noopener noreferrer">Create or manage your free Lotus account</a>.</p>
      </form>
      <template v-if="auth && !pending">
        <p v-if="previousTestnetBackup" role="status" data-testid="lotus-wallet-testnet-reset">{{ resetTestnetBackupMessage }}</p>
        <template v-if="walletKeyAvailable&&previous&&!unlocked">
          <p role="alert">The active wallet record cannot be read or is missing. Your previous encrypted copy has not been replaced. This explicitly restores that older local copy, not necessarily the latest backup. If its old credential is no longer available, keep this encrypted copy and use a clean device or browser with your private recovery code.</p>
          <label class="backup-consent"><input v-model="confirmPrevious" type="checkbox"> I want to restore the verified previous encrypted local copy.</label>
          <button type="button" data-testid="lotus-wallet-recover-previous" :disabled="busy||!confirmPrevious" @click="action('recover-previous')">Restore previous encrypted local copy</button>
        </template>
        <template v-if="walletKeyAvailable&&refreshingLocked&&!unlocked&&!previous">
          <p>The latest encrypted server copy must belong to this same wallet and unlock with your current credential. A failed verification will not replace the local wallet.</p>
          <label class="backup-consent"><input v-model="confirmRefresh" type="checkbox"> Retrieve the verified latest backup of this wallet.</label>
          <button type="button" data-testid="lotus-wallet-restore-current" :disabled="busy||!confirmRefresh" @click="action('restore-current')">Refresh local wallet from server backup</button>
        </template>
        <template v-if="walletKeyAvailable && !unlocked && !record && !recovering">
          <template v-if="availableBackups.length">
            <label for="lotus-restore-selection">Encrypted wallet to restore</label>
            <UiSelect id="lotus-restore-selection" v-model="selected" class="account-select" aria-label="Encrypted wallet to restore" :options="restoreBackupOptions" />
            <button type="button" data-testid="lotus-wallet-restore" :disabled="!selectedBackup||busy" @click="action('restore')">Restore encrypted backup</button>
            <details v-if="freshPassword && !legacy" class="create-another-wallet">
              <summary>Or create a new named wallet on this Lotus account</summary>
              <div class="field">
                <label for="lotus-restore-new-wallet-name">New wallet name</label>
                <input id="lotus-restore-new-wallet-name" v-model="newWalletName" data-testid="lotus-new-wallet-name" type="text" maxlength="64" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="e.g. Savings, Mining, Mobile">
              </div>
              <button type="button" class="secondary" data-testid="lotus-wallet-create-named" :disabled="busy" @click="action('create-named')">Create &amp; back up new wallet</button>
            </details>
          </template>
          <button v-else-if="freshPassword && !legacy" type="button" data-testid="lotus-wallet-create" :disabled="busy"
            @click="action('create')">Create account wallet</button>
        </template>
        <template v-if="walletKeyAvailable && !unlocked && recovering && freshPassword && !previous">
          <template v-if="!record && backups.length">
            <label for="lotus-recover-selection">Wallet to recover</label>
            <UiSelect id="lotus-recover-selection" v-model="selected" class="account-select" aria-label="Wallet to recover" :options="recoverBackupOptions" />
          </template>
          <p>Your Recovery Code or Recovery Shares are never sent to the account service. Recovery preserves the encrypted prior record, and does not replace an unrelated wallet.</p>
          <label for="lotus-private-recovery-code">Vase recovery code</label>
          <textarea id="lotus-private-recovery-code" v-model="recoveryCode" rows="4" maxlength="1629" autocomplete="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" placeholder="ms10vases… or one Recovery Share per line"></textarea>
          <p
            v-if="recoveryStatus.state !== 'empty'"
            role="status"
            data-testid="account-recovery-status"
            class="recovery-status"
            :class="'is-' + recoveryStatus.state"
          >{{ recoveryStatus.message }}</p>
          <button type="button" data-testid="lotus-wallet-recover" :disabled="busy||!recoveryCode||(!record&&!selectedBackup)" @click="action('recover-account')">Recover account wallet from code</button>
          <p class="small muted">This first option recovers locally without changing your server backup. After an account reset, a newer encrypted server copy may still need updating with your new credential.</p>
          <details>
            <summary>Recover and reconcile the latest server backup</summary>
            <p>Vase will verify that your recovery code belongs to this exact wallet, read the latest server revision and retain readable previous encrypted copies before updating the backup. A previously deleted backup stays deleted unless you later opt in again.</p>
            <label class="backup-consent"><input v-model="confirmRemoteRecovery" type="checkbox"> I choose to update this wallet’s existing encrypted server backup using my verified recovery code.</label>
            <label class="backup-consent"><input v-model="confirmUnreadableReplacement" type="checkbox" :disabled="!confirmRemoteRecovery"> If the exact server backup cannot be read, I also confirm deleting that unreadable encrypted record and recreating it only after local recovery succeeds.</label>
            <p class="small muted">Deletion is not a retry: the unreadable encrypted server copy may be lost permanently. Leave this unchecked to keep it unchanged and try again later.</p>
            <button type="button" data-testid="lotus-wallet-recover-server" :disabled="busy||!confirmRemoteRecovery||!recoveryCode||(!record&&!selectedBackup)" @click="action('recover-account-server')">Recover and update encrypted server backup</button>
          </details>
        </template>
        <template v-if="walletKeyAvailable && unlocked && !record && freshPassword">
          <p>Connect this already-unlocked wallet to your Lotus account without changing its keys. Your existing wallet password is required.</p>
          <label for="lotus-existing-wallet-password">Existing wallet password</label>
          <input id="lotus-existing-wallet-password" v-model="legacyPassword" name="local-vault-passphrase" type="password" autocomplete="current-password">
          <button type="button" :disabled="busy||!legacyPassword" data-testid="lotus-wallet-migrate" @click="action('migrate')">Connect existing wallet</button>
        </template>
        <template v-if="walletKeyAvailable && unlocked && record">
          <div class="account-cards">
            <section class="account-card" aria-labelledby="account-card-current">
              <div class="account-card-header">
                <h3 id="account-card-current" class="account-card-title">This wallet</h3>
                <span class="account-card-pill">{{ record.revision > 0 && !record.deleted ? `Backed up · rev ${record.revision}` : 'Not backed up' }}</span>
              </div>
              <div class="field">
                <label for="lotus-wallet-name-input">Wallet name (encrypted in backup)</label>
                <input id="lotus-wallet-name-input" v-model="walletNameInput" data-testid="lotus-wallet-name-input" type="text" maxlength="64" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="Default (e.g. Main Wallet, Mining, Savings)">
              </div>
              <button type="button" class="account-card-cta" data-testid="lotus-wallet-backup" :disabled="busy" @click="action('backup')">{{ record.revision > 0 && !record.deleted ? 'Save name & sync' : 'Back up to Lotus account' }}</button>
            </section>

            <section class="account-card" data-testid="lotus-cloud-wallets" aria-labelledby="account-card-wallets">
              <div class="account-card-header">
                <h3 id="account-card-wallets" class="account-card-title">Wallets on this Lotus account</h3>
                <span class="account-card-pill">{{ availableBackups.length }} {{ availableBackups.length === 1 ? 'wallet' : 'wallets' }}</span>
              </div>
              <p v-if="!availableBackups.length" class="account-card-hint">No cloud backups on this network yet. Name and back up this wallet above so you can restore or switch between wallets anytime.</p>
              <ul v-else class="cloud-wallet-list">
                <li v-for="item in availableBackups" :key="item.scope.WalletID" class="cloud-wallet-item" :class="{ 'is-current': item.scope.WalletID === currentWalletId }">
                  <div class="cloud-wallet-meta" :title="item.defaultAddress || item.scope.WalletID">
                    <strong class="cloud-wallet-title">{{ walletTitle(item) }}</strong>
                    <span class="small muted">{{ walletSubtitle(item) }}</span>
                  </div>
                  <span v-if="item.scope.WalletID === currentWalletId" class="cloud-wallet-badge">Active</span>
                  <button v-else type="button" class="secondary cloud-wallet-switch-btn" data-testid="lotus-wallet-switch-btn" :disabled="busy"
                    @click="switchTargetId = switchTargetId === item.scope.WalletID ? '' : item.scope.WalletID; confirmSwitchWallet = false">
                    {{ switchTargetId === item.scope.WalletID ? 'Cancel' : 'Switch to wallet' }}
                  </button>
                  <div v-if="switchTargetId === item.scope.WalletID" class="cloud-wallet-confirm">
                    <p v-if="record.revision === 0" class="recovery-status is-invalid" role="note">
                      Your current wallet has not been backed up to your Lotus account yet. It will be archived locally in this browser, or you can back it up above first.
                    </p>
                    <p v-else class="account-card-hint">Your current wallet will be archived locally and replaced by <strong>{{ walletDisplayName(item) }}</strong> in this browser.</p>
                    <label class="backup-consent"><input v-model="confirmSwitchWallet" type="checkbox"> <span>Switch this browser to {{ walletDisplayName(item) }}.</span></label>
                    <button type="button" class="account-card-cta" data-testid="lotus-wallet-switch-confirm" :disabled="busy || !confirmSwitchWallet" @click="action('switch-wallet')">Confirm switch</button>
                  </div>
                </li>
              </ul>
              <details v-if="freshPassword" class="account-accordion create-another-wallet">
                <summary>Create a new named wallet</summary>
                <div class="account-accordion-body">
                  <p>Creates a separate wallet with a new seed under this Lotus account and backs it up immediately. Your current wallet stays backed up (and archived locally).</p>
                  <div class="field">
                    <label for="lotus-new-wallet-name">New wallet name</label>
                    <input id="lotus-new-wallet-name" v-model="newWalletName" data-testid="lotus-new-wallet-name" type="text" maxlength="64" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="e.g. Savings, Mining, Travel">
                  </div>
                  <label class="backup-consent"><input v-model="confirmCreateNamed" type="checkbox"> <span>Archive my current local wallet and open the new named wallet in this browser.</span></label>
                  <button type="button" class="secondary account-card-cta" data-testid="lotus-wallet-create-named" :disabled="busy || !confirmCreateNamed" @click="action('create-named')">Create &amp; back up new wallet</button>
                </div>
              </details>
            </section>

            <section v-if="canPasskey" class="account-card" aria-labelledby="account-card-passkeys">
              <div class="account-card-header">
                <h3 id="account-card-passkeys" class="account-card-title">Passkey unlock</h3>
                <span v-if="localWraps.length" class="account-card-pill">{{ localWraps.length }} enrolled</span>
              </div>
              <p class="account-card-hint">A passkey can unlock this wallet only when it supports the required encryption capability. Other passkeys can still sign in to your account.</p>
              <div class="field">
                <label for="lotus-wallet-passkey-label">Passkey label (optional)</label>
                <input id="lotus-wallet-passkey-label" v-model="label" maxlength="60" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="e.g. MacBook Touch ID">
              </div>
              <button type="button" class="secondary account-card-cta" data-testid="lotus-wallet-passkey-enroll" :disabled="busy" @click="action('enroll-passkey')">Enroll a passkey</button>
              <details v-if="localWraps.length" class="account-accordion">
                <summary>Remove a local wallet passkey</summary>
                <div class="account-accordion-body">
                  <div class="field">
                    <label for="lotus-remove-wrap">Passkey wrapper</label>
                    <UiSelect id="lotus-remove-wrap" v-model="removeCredentialId" class="account-select" aria-label="Passkey wrapper" :options="localWrapOptions" />
                  </div>
                  <p>Removing a wrapper does not remove copies already saved on other devices. Manage the account credential separately.</p>
                  <div class="field">
                    <label>Type REMOVE to confirm<input v-model="confirmation" autocomplete="off" data-lpignore="true" data-1p-ignore="true"></label>
                  </div>
                  <button type="button" class="secondary account-card-cta" :disabled="busy||!removeCredentialId||confirmation!=='REMOVE'" @click="action('remove-passkey')">Remove wallet wrapper</button>
                </div>
              </details>
            </section>

            <section class="account-card" aria-labelledby="account-card-advanced">
              <div class="account-card-header">
                <h3 id="account-card-advanced" class="account-card-title">Security &amp; advanced</h3>
              </div>
              <div class="account-accordion-stack">
                <details v-if="freshPassword" class="account-accordion">
                  <summary>Change Lotus account password safely</summary>
                  <div class="account-accordion-body">
                    <form method="post" name="lotus-account-password-change" @submit.prevent="action('change-password')" autocomplete="on">
                      <p>Changes your shared Lotus account password (used in both Citizens and Vase) and re-encrypts your cloud wallet backup in one step. Every existing server backup is re-wrapped and verified before the new password activates.</p>
                      <div v-if="auth?.email || email" class="field">
                        <label for="lotus-change-password-email">Lotus account email</label>
                        <input id="lotus-change-password-email" type="email" name="username" :value="auth?.email || email" autocomplete="username" readonly class="readonly-email-input">
                      </div>
                      <div class="field">
                        <label for="lotus-new-password">New account password</label>
                        <input id="lotus-new-password" v-model="newPassword" name="new-password" type="password" minlength="12" passwordrules="minlength: 12; required: lower; required: upper; required: digit;" required autocomplete="new-password" @change="newPassword = $event.target.value">
                        <UiPasswordStrength v-bind="PASSWORD_STRENGTH_PROPS" :password="newPassword" data-testid="password-strength-meter" />
                      </div>
                      <div class="field">
                        <div class="field-label-row">
                          <label for="lotus-confirm-new-password">Confirm new account password</label>
                          <span
                            v-if="newPasswordConfirmation.length > 0"
                            class="pw-match"
                            :class="newPassword === newPasswordConfirmation ? 'is-match' : 'is-mismatch'"
                          >{{ newPassword === newPasswordConfirmation ? '✓ Passwords match' : 'Passwords don’t match' }}</span>
                        </div>
                        <input id="lotus-confirm-new-password" v-model="newPasswordConfirmation" name="confirm-new-password" type="password" minlength="12" passwordrules="minlength: 12; required: lower; required: upper; required: digit;" required autocomplete="new-password" @change="newPasswordConfirmation = $event.target.value">
                      </div>
                      <label class="backup-consent"><input v-model="confirmPasswordChange" type="checkbox"> <span>I have saved my private recovery code and want to change my account password.</span></label>
                      <button type="submit" class="account-card-cta" data-testid="lotus-wallet-password-change" :disabled="busy||!confirmPasswordChange||newPassword.length<12||newPassword!==newPasswordConfirmation">Change account password and preserve wallet</button>
                    </form>
                  </div>
                </details>
                <details v-if="record.revision>0&&!record.deleted" class="account-accordion">
                  <summary>Refresh encrypted backup from server</summary>
                  <div class="account-accordion-body">
                    <p>If another device updated the backup, you can explicitly retrieve its verified copy. This replaces the local wrapper manifest, not your wallet keys.</p>
                    <label class="backup-consent"><input v-model="confirmRefresh" type="checkbox"> <span>Replace this local envelope with the newer verified server copy.</span></label>
                    <button type="button" class="secondary account-card-cta" :disabled="busy||!confirmRefresh" @click="action('refresh')">Retrieve latest verified copy</button>
                  </div>
                </details>
                <details v-if="record.revision>0 && !record.deleted" class="account-accordion is-danger">
                  <summary>Delete server backup</summary>
                  <div class="account-accordion-body">
                    <p>This cannot erase your wallet keys or blockchain history. Keep your private recovery code; another device may already have copied the backup.</p>
                    <label class="backup-consent"><input v-model="confirmDelete" type="checkbox"> <span>I understand and want to delete my encrypted server backup.</span></label>
                    <button type="button" class="danger account-card-cta" data-testid="lotus-wallet-delete" :disabled="busy||!confirmDelete" @click="action('delete-backup')">Delete encrypted server backup</button>
                  </div>
                </details>
              </div>
            </section>
          </div>
        </template>
        <details class="account-accordion">
          <summary>Account security and device sessions</summary>
          <div class="account-accordion-body">
            <p>Account sessions determine who can use the backup service. Revoking a session does not erase an already-decrypted wallet or a local passkey wrapper. Changes require recent authentication.</p>
            <button type="button" class="secondary account-card-cta" :disabled="busy" data-testid="lotus-account-security-list" @click="refreshSecuritySettings">List account devices and passkeys</button>
            <template v-if="accountSettingsLoaded">
              <div class="field">
                <label for="lotus-session-select">Active session</label>
                <UiSelect v-if="sessionOptions.length" id="lotus-session-select" v-model="selectedSession" class="account-select" aria-label="Active session" :options="sessionOptions" />
                <p v-else class="account-card-hint">No active sessions found.</p>
              </div>
              <div class="field">
                <label for="lotus-passkey-select">Account passkey</label>
                <UiSelect v-if="passkeyOptions.length" id="lotus-passkey-select" v-model="selectedCredential" class="account-select" aria-label="Account passkey" :options="passkeyOptions" />
                <p v-else class="account-card-hint">No account passkeys registered.</p>
              </div>
              <label class="backup-consent"><input v-model="confirmSecurityChange" type="checkbox"> <span>I confirm revoking the selected session or removing the selected passkey.</span></label>
              <div class="actions">
                <button type="button" class="secondary" :disabled="busy||!selectedSession||!confirmSecurityChange" @click="changeSecuritySettings('session')">Revoke selected session</button>
                <button v-if="passkeyOptions.length" type="button" class="secondary" :disabled="busy||!selectedCredential||!confirmSecurityChange" @click="changeSecuritySettings('passkey')">Remove selected account passkey</button>
              </div>
            </template>
            <template v-if="canPasskey && (!unlocked || !record || !walletKeyAvailable)">
              <div class="field">
                <label for="lotus-account-passkey-label">Account passkey label</label>
                <input id="lotus-account-passkey-label" v-model="label" maxlength="60" autocomplete="off" data-lpignore="true" data-1p-ignore="true">
              </div>
              <button type="button" class="account-card-cta" :disabled="busy" @click="enrollAccountPasskey">Enroll a sign-in passkey</button>
            </template>
            <p><a href="https://lotus.net/citizens/" target="_blank" rel="noopener noreferrer">Manage email verification, account recovery and other Lotus account settings</a></p>
          </div>
        </details>
      </template>
      <p v-if="pending" role="status">Checking account and wallet…</p>
      <p v-if="status" role="status" data-testid="lotus-wallet-status">{{status}}</p>
      <p v-if="error" role="alert" class="error">{{error}}</p>
      <div class="actions account-footer-actions">
        <button v-if="!unlocked&&record&&!previous" type="button" class="text-button" :disabled="pending||busy" @click="toggleRefreshLocked">{{ refreshingLocked ? 'Return to normal unlock' : 'Use latest account backup to unlock' }}</button>
        <button v-if="!unlocked&&!previous&&(auth||record)" type="button" class="text-button" :disabled="pending||busy" @click="toggleRecovery">{{ recovering ? 'Return to normal unlock' : 'Recover with Recovery Code after account reset' }}</button>
        <button v-if="expanded&&!record&&!hideHeading" type="button" class="secondary" :disabled="pending||busy" @click="cancel">Close account options</button>
        <button v-if="auth" type="button" class="secondary" :disabled="pending||busy" @click="clearCredentials">Authenticate again</button>
        <button v-if="auth||record" type="button" class="text-button" :disabled="pending||busy" @click="switchAccount">Sign out of Lotus account</button>
      </div>
    </template>
    </template>
  </section>
</template>
<style scoped>
.account-wallet-panel {display:grid; gap:.85rem;}
.account-wallet-panel.is-standalone {border:0; padding:0; margin:0; background:transparent;}
.account-wallet-panel.is-standalone > p:first-child {margin:0; font-size:.9rem; line-height:1.4;}
.account-wallet-panel form {display:grid; gap:.7rem;}
.account-wallet-panel .field {display:grid; gap:.3rem;}
.account-wallet-panel label {margin:0; font-size:.86rem; font-weight:600; color:var(--text-label, var(--text-primary));}
.account-wallet-panel .backup-consent {display:flex; align-items:flex-start; gap:.55rem; font-size:.86rem; font-weight:400; line-height:1.4; color:var(--text-secondary);}
.account-wallet-panel .backup-consent input {flex:none; margin-top:.15rem;}
.account-cards {
  display: grid;
  gap: .95rem;
}
.account-card {
  display: grid;
  gap: .75rem;
  padding: 1rem 1.1rem;
  border-radius: 14px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  background: rgba(255, 255, 255, 0.03);
}
.account-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.account-card-title {
  margin: 0;
  font-size: .96rem;
  font-weight: 600;
  color: var(--text-primary);
}
.account-card-pill {
  font-size: .75rem;
  font-weight: 600;
  padding: .18rem .55rem;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-secondary);
}
.account-card-hint {
  margin: 0;
  font-size: .86rem;
  font-weight: 400;
  line-height: 1.45;
  color: var(--text-secondary);
}
.account-card-cta {
  width: 100%;
}
.account-accordion-stack {
  display: grid;
  gap: .55rem;
}
.account-accordion {
  border-radius: 11px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  background: rgba(255, 255, 255, 0.025);
  overflow: hidden;
}
.account-accordion.is-danger {
  border-color: rgba(239, 68, 68, 0.28);
}
.account-accordion > summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .72rem .9rem;
  font-size: .88rem;
  font-weight: 600;
  color: var(--text-primary);
  user-select: none;
}
.account-accordion > summary::-webkit-details-marker {
  display: none;
}
.account-accordion > summary::after {
  content: '▾';
  font-size: .85rem;
  color: var(--text-secondary);
  transition: transform 140ms ease;
}
.account-accordion[open] > summary::after {
  transform: rotate(180deg);
}
.account-accordion > summary:hover {
  background: rgba(255, 255, 255, 0.04);
}
.account-accordion.is-danger > summary {
  color: #fca5a5;
}
.account-accordion-body {
  display: grid;
  gap: .7rem;
  padding: .15rem .9rem .9rem;
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
}
.account-accordion-body > :first-child {
  margin-top: .55rem;
}
.account-wallet-panel details p {
  margin: 0;
  font-size: .86rem;
  font-weight: 400;
  line-height: 1.45;
  color: var(--text-secondary);
}
.account-wallet-panel .field-label-row {display:flex; align-items:baseline; justify-content:space-between; gap:.5rem;}
.account-wallet-panel .inline-forgot-btn {width:auto; min-height:24px; padding:.1rem .2rem; border:0; background:transparent; box-shadow:none; color:var(--text-secondary); font-size:.82rem; font-weight:500;}
.account-wallet-panel .inline-forgot-btn:hover:not(:disabled) {background:transparent; color:var(--text-primary); text-decoration:underline; transform:none; box-shadow:none;}
.account-wallet-panel .reset-warning-box {line-height:1.4; font-weight:500;}
.account-wallet-panel .pw-match {font-size:.8rem; font-weight:600;}
.account-wallet-panel .pw-match.is-match {color:var(--status-ok, #34d399);}
.account-wallet-panel .pw-match.is-mismatch {color:#fca5a5;}
.account-wallet-panel input:not([type=checkbox]),.account-wallet-panel select {width:100%; max-width:100%; box-sizing:border-box; font-size:1rem; padding:.6rem .75rem;}
.restore-note {margin:0; font-size:.82rem; line-height:1.35;}
.account-signin-actions {display:grid; gap:.55rem; margin-top:.25rem;}
.account-signin-actions button {width:100%;}
.account-footer-actions {display:flex; flex-wrap:wrap; gap:.45rem;}
.account-footer-actions:empty {display:none;}
.signup-inline-links {display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:.35rem .75rem; margin-top:.15rem;}
.signup-inline-links .text-button {
  width: auto;
  min-height: 28px;
  padding: .25rem .15rem;
  border: 0;
  border-radius: .35rem;
  background: transparent;
  box-shadow: none;
  color: var(--text-secondary);
  font-size: .85rem;
  font-weight: 500;
}
.signup-inline-links .text-button:hover:not(:disabled) {
  background: transparent;
  color: var(--text-primary);
  text-decoration: underline;
  transform: none;
  box-shadow: none;
}
.readonly-email-input {
  border-color: rgba(52, 211, 153, 0.35);
  background: rgba(52, 211, 153, 0.08);
  color: var(--text-primary);
  font-weight: 600;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.backup-consent {display:flex;align-items:start;gap:.5rem}
.backup-consent input {flex:none}
.account-wallet-panel a {overflow-wrap:anywhere}
.recovery-status {
  margin: 0;
  padding: .5rem .7rem;
  border-radius: .6rem;
  font-size: .85rem;
  font-weight: 600;
  border: 1px solid transparent;
}
.recovery-status.is-valid {
  background: rgba(52, 211, 153, 0.12);
  border-color: rgba(52, 211, 153, 0.35);
  color: var(--status-ok);
}
.recovery-status.is-incomplete {
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.35);
  color: #7dd3fc;
}
.recovery-status.is-invalid {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.4);
  color: #fca5a5;
}
.account-select {
  width: 100%;
}
.account-signed-in-card {
  display: inline-flex;
  align-items: center;
  gap: .5rem;
  padding: .55rem .8rem;
  border-radius: 10px;
  border: 1px solid rgba(52, 211, 153, 0.35);
  background: rgba(52, 211, 153, 0.1);
  color: var(--text-primary);
  font-size: .9rem;
}
.account-signed-in-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--status-ok, #34d399);
  flex: none;
}
.cloud-wallets-section {
  display: grid;
  gap: .55rem;
  margin-top: .35rem;
  padding-top: .65rem;
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
}
.cloud-wallets-heading {
  margin: 0;
  font-size: .95rem;
  font-weight: 600;
}
.cloud-wallet-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: .45rem;
}
.cloud-wallet-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .6rem .75rem;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  background: rgba(255, 255, 255, 0.03);
}
.cloud-wallet-item.is-current {
  border-color: rgba(52, 211, 153, 0.4);
  background: rgba(52, 211, 153, 0.08);
}
.cloud-wallet-meta {
  display: grid;
  gap: .15rem;
  min-width: 0;
}
.cloud-wallet-title {
  font-size: .92rem;
  overflow-wrap: anywhere;
}
.cloud-wallet-badge {
  font-size: .78rem;
  font-weight: 600;
  padding: .2rem .55rem;
  border-radius: 999px;
  background: rgba(52, 211, 153, 0.18);
  color: var(--status-ok, #34d399);
}
.cloud-wallet-switch-btn {
  width: auto;
  padding: .4rem .75rem;
  font-size: .85rem;
}
.cloud-wallet-confirm {
  flex: 1 0 100%;
  display: grid;
  gap: .5rem;
  padding-top: .45rem;
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
}
.create-another-wallet {
  margin-top: .2rem;
}
</style>
