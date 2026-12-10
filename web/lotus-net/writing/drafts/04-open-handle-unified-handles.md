# Open Handle (`open-handle/1`): Human-Readable Crypto Payments Without Name-Squatting or Lock-In

Nobody wants to read `xpi1qm60u00upp8nk6w746…` over the phone to split dinner.

Cash App and Venmo won everyday users because paying `@alice` takes two seconds. In crypto, attempts to replicate that experience usually fall into one of two traps:

1. **Custodial silos:** A single company owns the username table and can freeze your handle, censor your account, or disappear tomorrow.
2. **Speculative global name registries:** A single on-chain namespace where bots squat every common first name on day one and charge normal people rent forever.

We already solved federated human-readable naming on the open internet forty years ago: **email-style domain addressing (`alice@example.com`)**.

## How `open-handle/1` Works

Lotus's unified handle system—implemented in `@givelotus/open-handle` and built directly into Vase—takes that proven federated model and adds the cryptographic verification that web2 payment apps lack:

- **Natural formats for everyone:** Type `@alice` (which cleanly qualifies to your configured default domain, such as `alice@lotus.net`), `alice@yourfamily.org`, or even a bare organization domain like `bakery.example` (`_@bakery.example`).
- **Anyone can self-host:** Any community, church, business, or family with a domain name can serve handles for its own people—zero permission from Lotus, zero global namespace rent, zero squatting.
- **Cryptographically signed & pinned:** Unlike naive DNS or HTTP lookups where a hacked web server can quietly swap your address for an attacker's, `open-handle/1` records are **cryptographically signed** and **key-pinned** by the wallet (`verifyOpenHandleSignature` + `verifyOpenHandlePin`). If a server is compromised and tries to substitute an unauthorized destination, Vase catches the mismatch and refuses to pay silently.
- **Paired with stealth payment codes:** A handle does not have to expose a static public address where anyone on Earth can inspect your entire balance history. In Vase, a handle resolves directly to a **Type-2 stealth payment code** (`xpi1z…`), so every sender derives a fresh, private one-time address automatically.

## Chain-Agnostic, Built for Real Commerce

Just like `browser-connect/1` and LRC-1, `open-handle/1` is designed to resolve payment destinations across chains—not trap users inside a single ecosystem.

Everyday money should feel as effortless as sending an email or a text message, without handing control of your identity or your funds to a middleman. That is what real payment infrastructure looks like.

*Try handles live in [Vase Wallet](https://wallet.lotus.net/) or explore the [Lotus Developer Portal](https://lotus.net/developers/).*
