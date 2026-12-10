# Why We Built Standard #15: `browser-connect/1` and Why Deterministic Keys Beat Passkeys

Every engineer knows xkcd #927. Fourteen competing standards exist, someone declares we need one universal standard, and suddenly there are fifteen.

I hate standard proliferation. When we started connecting Vase to websites for login and one-click checkout, our first instinct was to adopt whatever the industry already had.

Then we audited what the industry actually built, and every option broke on the basics.

Injected globals like `window.ethereum` and `window.solana` let any site probe which wallets you installed in under a millisecond before you click a thing. EIP-6963 fixed provider collisions, yet extensions still answer unprompted page broadcasts on load, handing ad trackers a clean fingerprint bitmask. Cloud relays like WalletConnect route sessions through third-party servers, adding latency and a central chokepoint while leaking metadata by design.

Worse, none of the mainstream wallet standards handle real-world commerce. A store can't ask for your saved delivery address inside the payment prompt, so buying a physical shirt with crypto still forces you through a twelve-field form like it's 1999. Tap "Buy" on a phone without a desktop extension installed and most crypto apps throw an error, or render a QR code on the exact phone screen you're already holding.

Crypto built wallet standards for token speculators and forgot that normal people buy physical things on phones.

We didn't want another Lotus-only silo. From day one, we built `browser-connect/1` on CAIP-2 and CAIP-19, the cross-chain IDs for networks and assets. The reference SDK is published on npm as [`@givelotus/browser-connect`](https://www.npmjs.com/package/@givelotus/browser-connect). Ethereum, Solana, Bitcoin, and Lotus all speak the exact same envelope.

## Stealth Handshakes: Stop Announcing Your Wallet to Every Tracker

In `browser-connect/1`, a wallet extension injects nothing into the page and answers no unprompted broadcasts. Websites can't tell you own a wallet until you explicitly click **Sign in with Vase** or **Buy with Vase**.

Only then does the site open a private browser `MessageChannel`. That creates a direct pipe between the page and the extension that third-party scripts on the page can't eavesdrop on.

If no extension answers within a few hundred milliseconds, the SDK falls back to a plain HTTPS Universal Link. In Vase's default config, that's `xpi.cash/a` for login and `xpi.cash/s` for payment. Native mobile wallets intercept the link through OS App Links, while everyone else is routed to the web wallet. That domain isn't a session relay. It never sits in the middle of desktop traffic, and any wallet can point the fallback to its own host. You hit zero dead ends, and you never stare at a QR code on your own phone.

## Passkeys Are a Cage for Your Root Identity

The web industry spent the last three years selling **Passkeys** as the death of passwords. Passkeys do one narrow job well: unlocking a local encrypted vault with your thumb or face.

As the root of your online identity, passkeys are a cage.

When you create a passkey on a new site, your device generates a random credential and stores it inside Apple iCloud Keychain or Google Password Manager. Third-party managers like 1Password and Bitwarden sync passkeys across platforms, and FIDO is drafting credential-export specs. You're still trusting a synced vault or an export tool controlled by a vendor to keep your logins alive. There is no offline root you can write on paper and restore on a fresh Linux laptop ten years from now. Lose your cloud account, or decide you're done renting your digital life from a platform, and you're negotiating for your own identity back.

Convenience is not ownership. Platform sync is not portability.

The login half of our protocol (`browser-connect-auth/1`) uses deterministic per-site key derivation (**SLIP-0013**) and **BIP-340 Schnorr signatures** instead.

From one **Lotus Recovery Code (LRC-1)**, Vase derives a unique keypair for every website origin. `lotus.net` gets one keypair, while a local coffee roaster gets a completely different one, so sites can't correlate you across the web. Those login keys are cryptographically isolated from your funds, meaning a website you log into can't see your balance or spend a coin. Drop your phone in a lake, and restoring one recovery code on any device restores your login to every site you've used across iOS, Android, macOS, Windows, Linux, or a browser tab without asking iCloud or Google for permission.

The real trade-off is obvious, so let's name it plainly: one deterministic root concentrates recovery power in one secret. If someone steals that root, they don't just get one site, they get the whole tree. So LRC-1 builds M-of-N **Recovery Shares** straight into the backup format, ensuring one stolen sheet of paper reveals zero bits of your key.

Keep passkeys in the one job they do well: fast biometric unlock for your local device. Keep your identity under your own keys.

## One-Click Checkout for Physical Goods

When a merchant sells something that arrives in a box, `browser-connect/1` lets the site request your name, email, phone number, and delivery address inside the payment intent itself.

Vase shows one confirmation screen with the exact item, the exact recipient, the maximum fee, and the saved delivery address you're sharing with this merchant.

One tap signs, broadcasts, and returns both the verifiable on-chain receipt and your delivery details. You skip account signups, sixteen-digit card numbers, and the three-percent card-network tax. Merchants still handle fulfillment and refunds directly, just like cash. A payment protocol doesn't replace customer service.

We didn't build standard #15 because we like writing specs. We built it because the first fourteen still can't buy a t-shirt on an iPhone without tracking you or locking you into someone else's cloud. Nothing more.

*Read the full spec at [lotus.net/developers/specs/browser-connect/](https://lotus.net/developers/specs/browser-connect/) or install `@givelotus/browser-connect` from npm.*
