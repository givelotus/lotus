# Why We Built Standard #15: `browser-connect/1` and Why SLIP-0013 Beats Passkeys

Every engineer knows xkcd #927: *"There are 14 competing standards. Ridiculous! We need one universal standard."* Soon, there are 15.

We hate standard proliferation as much as anyone. When we started connecting Vase Wallet to websites—for passwordless login, one-click checkout, and merchant receipts—our first instinct was to adopt whatever the rest of the industry already used.

Then we actually audited the existing standards against what everyday users need. Every single one failed on fundamentals:

- **Injected globals (`window.ethereum`, `window.solana`):** Any website you visit—including ad trackers and analytics scripts—can silently probe which wallets you have installed and fingerprint your browser before you ever click a button.
- **Centralized cloud relays (WalletConnect):** Every session routes through third-party relay infrastructure, adding latency, single points of failure, and metadata leakage.
- **No real-world commerce primitives:** None of the mainstream wallet connection standards let a website ask for a saved shipping address and email inside the same one-click payment prompt. Buying a physical shirt still forces you to fill out a 12-field form like it is 1999.
- **Broken mobile fallback:** If a user taps "Buy" in Safari or an in-app browser without a desktop extension installed, most crypto dApps either throw an error or dump a QR code onto the exact phone screen the user is already holding.

We did not want to build a Lotus-only hack. So when we wrote **`browser-connect/1`** (published on npm as [`@givelotus/browser-connect`](https://www.npmjs.com/package/@givelotus/browser-connect)), we designed it on **CAIP-2 / CAIP-19** from day one so Ethereum (`eip155:1`), Solana, Bitcoin, and Lotus can all speak the exact same clean protocol.

## Stealth MessageChannel: Zero Browser Fingerprinting

In `browser-connect/1`, a wallet extension does **not** inject global objects into every page you browse. Instead, when you explicitly click **Sign in with Vase** or **Buy with Vase**, the site initiates a private `MessageChannel` handshake. Until you ask to connect, websites cannot tell whether you own a wallet at all.

And if no browser extension responds within a few hundred milliseconds—for example, on iOS Safari or a fresh laptop—the exact same SDK seamlessly falls back to a standard HTTPS Universal Link (`https://xpi.cash/a` for login, `https://xpi.cash/s` for payment). Native mobile wallets intercept it via OS App Links; everyone else lands cleanly in the Vase Web PWA with zero dead ends.

## Why SLIP-0013 Beats Passkeys for Web Identity

The web industry has spent the last three years pushing **Passkeys** (WebAuthn) as the replacement for passwords. Passkeys are genuinely great for one thing: unlocking a local encrypted vault with Touch ID or Face ID.

As the *root of your online identity*, however, passkeys have a quiet trap: **platform lock-in**. Every time you create a passkey on a new site, your phone generates a random credential and locks it inside Apple iCloud Keychain or Google Password Manager. There is no single master seed you can write down and restore on a fresh Linux machine ten years from now. Lose access to your Apple or Google account—or decide to leave their ecosystem—and your logins are stranded.

`browser-connect-auth/1` takes a cleaner approach built on **SLIP-0013** and **BIP-340 Schnorr signatures**:

1. From your single Lotus Recovery Code (LRC-1) master seed, Vase deterministically derives a **unique, unlinkable keypair for every website origin** (for example, `lotus.net` gets one keypair; a local shop gets a completely different one).
2. Because each origin gets its own derived key, websites **cannot correlate your identity across the web**.
3. Yet if you ever lose your phone, restoring your single recovery code on *any* device—iOS, Android, macOS, Windows, Linux, or a web browser—immediately restores your login to every site you ever used. Zero iCloud, zero Google, zero vendor lock-in.

Passkeys stay in the one job they excel at: fast biometric unlock of your local device vault. Your identity belongs to you.

## One-Click Physical Checkout Without Forms

When a merchant sells a shippable good—a book, coffee beans, or a framed fine-art print—`browser-connect/1` lets the checkout request `requestedCustomerInfo` (`name`, `email`, `phone`, `shippingAddress`) alongside the payment intent.

Vase shows you **one calm confirmation screen**: the exact item, the exact recipient, the exact maximum network fee, and the saved shipping address you are sharing with this merchant. One tap signs, broadcasts, and returns both the verifiable on-chain receipt and your shipping details.

No account creation. No 16-digit card number. No 3% card-network tax. Just cash that works on the modern web.

*Explore the spec at [lotus.net/developers/specs/browser-connect/](https://lotus.net/developers/specs/browser-connect/) or install `@givelotus/browser-connect` from npm.*
