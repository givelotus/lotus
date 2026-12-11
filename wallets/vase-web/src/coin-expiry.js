// What the wallet tells a person about funds that expire, and what it remembers
// for the locked screen. The rule itself (which funds, when, at what cost) is
// `planCoinRenewal` in @givelotus/lotus-wallet; nothing here decides it.
//
// Every sentence a person can read about expiry is in this file.
import { COIN_RENEWAL_POLICY, renewalMarginBlocks } from '@givelotus/lotus-wallet';
import { formatXpi } from './profile.js';

/** The most a refresh may cost, as a share of what it refreshes: "2%". */
const feeBound = `${100 / Number(COIN_RENEWAL_POLICY.maxFeeDivisor)}%`;

const lockedKey = 'vase-funds-expiry:1';

function onDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** "6 months", "3 weeks", "2 days": how often the wallet has to be opened. */
export function plainDuration(seconds) {
  const days = seconds / 86_400;
  const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (days >= 365) return count(Math.floor(days / 365.25) || 1, 'year');
  if (days >= 60) return count(Math.floor(days / 30.4375), 'month');
  if (days >= 14) return count(Math.floor(days / 7), 'week');
  if (days >= 1) return count(Math.floor(days), 'day');
  if (seconds >= 3_600) return count(Math.floor(seconds / 3_600), 'hour');
  return count(Math.max(1, Math.floor(seconds / 60)), 'minute');
}

/** The one line shown where the person can see a refresh happened. */
export function refreshedLine(fee) {
  return `Refreshed your funds so they don't expire. Cost: ${formatXpi(fee)}.`;
}

export const activityCopy = {
  renewalTitle: 'Refreshed your funds',
  claimedTitle: 'Expired and claimed by someone else',
  claimedDetail: 'These funds passed their expiry date before the wallet was opened, and someone else claimed them. They cannot be recovered.',
};

/**
 * The notices for one result of `wallet.renewCoins()`, most serious first. Each is
 * `{ id, tone, text }`; `tone` is `quiet`, `warning` or `loss`.
 */
export function expiryNotices(outcome, now = Date.now()) {
  if (!outcome?.lifespan) return [];
  const notices = [];
  const openEvery = plainDuration(
    renewalMarginBlocks(outcome.lifespan) * outcome.lifespan.targetBlockIntervalSeconds,
  );
  if (outcome.lost) {
    const what = outcome.lost.value > 0n ? formatXpi(outcome.lost.value) : 'Some of your tokens';
    notices.push({
      id: 'lost',
      tone: 'loss',
      text: `${what} in this wallet expired before it was refreshed and is gone. Funds that are not `
        + `refreshed in time can be claimed by someone else. Open your wallet at least once every `
        + `${openEvery} and it will refresh your funds for you.`,
    });
  }
  const rescued = outcome.renewed.filter(row => row.atRisk);
  if (rescued.length > 0) {
    const value = rescued.reduce((sum, row) => sum + row.value, 0n);
    const fee = rescued.reduce((sum, row) => sum + row.fee, 0n);
    notices.push({
      id: 'rescued',
      tone: 'warning',
      text: `${formatXpi(value)} was close to or past its expiry date, when someone else could have `
        + `claimed it. It is being refreshed now. Cost: ${formatXpi(fee)}. Open your wallet at least `
        + `once every ${openEvery} to keep this from happening.`,
    });
  }
  if (outcome.failed > 0n) {
    notices.push({
      id: 'failed',
      tone: 'warning',
      text: `${formatXpi(outcome.failed)} needs refreshing and could not be refreshed just now. `
        + 'Keep the wallet open and it will try again.',
    });
  }
  if (outcome.tooSmall) {
    const expired = outcome.tooSmall.secondsLeft <= 0;
    notices.push({
      id: 'too-small',
      tone: 'warning',
      text: `${formatXpi(outcome.tooSmall.value)} is too small to be worth refreshing: the fee would be `
        + `more than ${feeBound} of it. `
        + (expired
          ? 'It has passed its expiry date and someone else can claim it. Spend it now if you want to keep it.'
          : `It expires around ${onDate(now + outcome.tooSmall.secondsLeft * 1000)}. After that, someone `
            + 'else can claim it. Spend it, or receive more funds so it can be refreshed with them.'),
    });
  }
  if (outcome.tokens) {
    const expired = outcome.tokens.secondsLeft <= 0;
    notices.push({
      id: 'tokens',
      tone: 'warning',
      text: (expired
        ? 'Some of your tokens have passed their expiry date and someone else can claim them. '
        : `Some of your tokens expire around ${onDate(now + outcome.tokens.secondsLeft * 1000)}. After `
          + 'that, someone else can claim them. ')
        + 'The wallet does not refresh tokens for you. To keep them, send them to your own address.',
    });
  }
  const routine = outcome.renewed.filter(row => !row.atRisk);
  if (routine.length > 0) {
    notices.push({
      id: 'refreshed',
      tone: 'quiet',
      text: refreshedLine(routine.reduce((sum, row) => sum + row.fee, 0n)),
    });
  }
  return notices;
}

/**
 * Remember, for the locked screen, when funds next need refreshing and when the first of them
 * could be claimed. Only two dates are stored: no amounts, addresses or keys.
 */
export function rememberExpiry(outcome, now = Date.now()) {
  try {
    if (!outcome?.lifespan || outcome.earliestExpirySeconds === undefined) {
      localStorage.removeItem(lockedKey);
      return;
    }
    const stillDue = Boolean(outcome.tooSmall || outcome.tokens || outcome.failed > 0n);
    const refreshIn = stillDue ? 0 : outcome.nextRenewalSeconds;
    if (refreshIn === undefined) {
      localStorage.removeItem(lockedKey);
      return;
    }
    localStorage.setItem(lockedKey, JSON.stringify({
      refreshFrom: now + refreshIn * 1000,
      expiresAt: now + outcome.earliestExpirySeconds * 1000,
    }));
  } catch {
    // The reminder is a convenience; storage being unavailable must not stop the wallet.
  }
}

export function forgetExpiry() {
  try { localStorage.removeItem(lockedKey); } catch { /* nothing to forget */ }
}

/**
 * What to say on the locked screen, or '' when nothing needs doing yet. A locked wallet holds
 * no keys, so it cannot refresh anything: the person has to unlock it.
 */
export function lockedExpiryPrompt(now = Date.now()) {
  let record;
  try {
    record = JSON.parse(localStorage.getItem(lockedKey) ?? 'null');
  } catch {
    return '';
  }
  if (!record || !Number.isFinite(record.refreshFrom) || !Number.isFinite(record.expiresAt)) return '';
  if (now >= record.expiresAt) {
    return `Some of your funds passed their expiry date on ${onDate(record.expiresAt)}, and someone else `
      + 'can now claim them. Unlock your wallet to refresh what is still there.';
  }
  if (now >= record.refreshFrom) {
    return `Some of your funds need refreshing before ${onDate(record.expiresAt)}. Unlock your wallet `
      + 'and it will do this for you. After that date, someone else could claim them.';
  }
  return '';
}
