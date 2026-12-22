export const pendingTradeInvitationKey = 'lotus.pending-trade-invitation.v1'

export function tradeInvitationFromHash(hash) {
  const code = new URLSearchParams(hash.slice(1)).get('trade') ?? ''
  return /^[A-Za-z0-9_-]{32}$/.test(code) ? code : ''
}
