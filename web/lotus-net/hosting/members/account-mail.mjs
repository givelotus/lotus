const deliveryEndpoint = 'https://api.brevo.com/v3/smtp/email'

const messages = {
  verification: {
    subject: 'Verify your Lotus account',
    action: 'Verify your email',
    path: '/api/auth/verify-email',
  },
  'password-reset': {
    subject: 'Reset your Lotus password',
    action: 'Reset your password',
    path: '/review/reset-password/',
  },
}

export function createBrevoAccountMail({ apiKey, sender, origin, fetchImpl = fetch }) {
  if (!/^[!-~]+$/.test(apiKey ?? '') || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender ?? '')) {
    throw new Error('Set the Lotus account mail key and verified sender mailbox.')
  }

  return async function sendAccountLink(recipient, url, kind) {
    const message = Object.hasOwn(messages, kind) && messages[kind]
    const link = new URL(url)
    if (!message || link.origin !== origin || link.pathname !== message.path || link.username || link.password) {
      throw new Error('Invalid Lotus account link.')
    }
    const response = await fetchImpl(deliveryEndpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify({
        sender: { name: 'Lotus', email: sender },
        to: [{ email: recipient, contactPixelTrackingConsent: false }],
        subject: message.subject,
        textContent: message.action + ' using this link:\n\n' + link.href
          + '\n\nThe link expires in 15 minutes. If you didn’t request it, you can ignore this email.',
      }),
    })
    if (!response.ok) throw new Error('Lotus account email delivery failed.')
    const { messageId } = await response.json()
    if (typeof messageId !== 'string' || !messageId) {
      throw new Error('The mail provider did not confirm receipt.')
    }
  }
}
