# Why We Built Standard #15: `browser-connect/1` and Why SLIP-0013 Beats Passkeys

Every engineer knows xkcd #927. Fourteen competing standards exist, someone declares we need one universal standard, and suddenly there are fifteen.

I hate standard proliferation. When we started connecting Vase Wallet to websites for login and one-click checkout, our first instinct was to adopt whatever the industry already had.

Then we audited what the industry actually shipped. Every single option failed on the basics:

- **Injected globals (`window.ethereum`, `window.solana`):** Any website you visit can silently probe which wallets you installed before you click a thing. Ad trackers use it to fingerprint your browser.
- **Cloud relays (WalletConnect):** Every session routes through third-party relay servers. You get extra latency, a central chokepoint, and metadata leakage baked into the protocol.
- **Zero real-world commerce:** None of the mainstream wallet standards let a store ask for a saved shipping address inside the payment prompt. Buy a physical shirt with crypto and you still fill out a twelve-field form like it is 1999.
- **Broken mobile flows:** Tap "Buy" on a phone without a desktop extension installed and most crypto apps throw an error. Worse, they render a QR code on the exact phone screen you are already holding.

That is not a minor UX gap. It is an ecosystem that built for token speculators and forgot normal people buy physical things on phones.

We did not want another Lotus-only silo. We built **`browser-connect/1`** (published on npm as [`@givelotus/browser-connect`](https://www.npmjs.com/package/@givelotus/browser-connect)) on **CAIP-2** and **CAIP-19** from day one. Ethereum, Solana, Bitcoin, and Lotus can all speak the exact same protocol.

## Stealth MessageChannel: Stop Announcing Your Wallet to Every Tracker

In `browser-connect/1`, a wallet extension injects nothing into the page. Websites cannot tell you own a wallet until you explicitly click **Sign in with Vase** or **Buy with Vase**.

Only then does the site open a private `MessageChannel` handshake.

If no extension answers within a few hundred milliseconds, the SDK falls back to a plain HTTPS Universal Link (`https://xpi.cash/a` for login, `https://xpi.cash/s` for payment). Native mobile wallets catch it through OS App Links. Everyone else lands in the Vase Web app. No dead ends. No QR code staring back at you on your own phone.

## Passkeys Are a Trap for Your Root Identity

The web industry spent the last three years selling **Passkeys** as the death of passwords. Passkeys are good at one narrow job: unlocking a local encrypted vault with your thumb or face.

As the root of your online identity, passkeys are a cage.

Every time you create a passkey on a new site, your phone generates a random credential and locks it inside Apple iCloud Keychain or Google Password Manager. There is no single master seed you can write down and restore on a fresh Linux laptop ten years from now. Lose your Apple or Google account, or decide you are done renting your digital life from them, and your logins are stranded.

Convenience is not ownership. Platform sync is not portability.

`browser-connect-auth/1` uses **SLIP-0013** and **BIP-340 Schnorr signatures** instead:

1. From your single Lotus Recovery Code (LRC-1), Vase deterministically derives a unique keypair for every website origin. `lotus.net` gets one keypair. A local coffee roaster gets a completely different one.
2. Because every site sees a different derived key, sites cannot correlate you across the web.
3. Drop your phone in a lake, and restoring one recovery code on any device restores your login to every site you ever used. iOS, Android, macOS, Windows, Linux, or a browser tab. No iCloud. No Google. No permission required.

Keep passkeys in the one job they do well: fast biometric unlock for your local device. Keep your identity under your own keys.

## One-Click Checkout for Physical Goods

When a merchant sells something that ships in a box, `browser-connect/1` lets the site request `requestedCustomerInfo` (`name`, `email`, `phone`, `shippingAddress`) inside the payment intent itself.

Vase shows one screen. Exact item. Exact recipient. Exact maximum fee. The saved shipping address you are sharing with this merchant.

One tap signs, broadcasts, and returns both the verifiable on-chain receipt and your shipping details. No account signup. No sixteen-digit card number. No three-percent card-network tax.

We did not build standard #15 because we like writing specs. We built it because the first fourteen still cannot buy a t-shirt on an iPhone without tracking you or locking you into Apple.

*Read the full spec at [lotus.net/developers/specs/browser-connect/](https://lotus.net/developers/specs/browser-connect/) or install `@givelotus/browser-connect` from npm.*
