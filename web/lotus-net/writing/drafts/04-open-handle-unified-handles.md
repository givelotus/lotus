# Open Handle (`open-handle/1`): Paying `@alice` Without Name-Squatters or Custodians

Try reading `xpi1qm60u00upp8nk6w746...` over the phone to split dinner. Nobody is going to do it.

Cash App and Venmo won everyday payments for one simple reason: paying `@alice` takes two seconds. When crypto tries to copy that, it almost always crashes into one of two ditches:

1. **Custodial silos:** One company owns the username database. They can freeze your handle, lock your account, or shut down next year.
2. **Speculative on-chain registries:** One global namespace where bots squat every normal first name in the first ten minutes and charge ordinary people rent forever.

This is a solved problem. The open internet solved federated human-readable naming forty years ago: **domain-scoped addressing (`alice@example.com`)**.

Nobody asks ICANN for permission to give everyone in their family an email address. Nobody pays a squatter for `mom@yourfamily.org`.

## How `open-handle/1` Works

Lotus's unified handle protocol—shipped in `@givelotus/open-handle` and wired straight into Vase—takes federated naming and adds the cryptographic verification that web2 payment apps never bothered to build:

- **Natural handles for normal people:** Type `@alice` and Vase qualifies it to your default domain (like `alice@lotus.net`). Type `alice@yourfamily.org` for a personal domain. Type `bakery.example` to pay a shop's root handle (`_@bakery.example`).
- **Zero gatekeepers, zero rent:** Any family, church, club, or business with a domain name can host handles for its own people. No permission from Lotus. No global auction.
- **Signed and key-pinned:** Plain DNS or HTTP lookups have an obvious attack: hack the web server, swap Alice's address for yours, and silently steal incoming payments. `open-handle/1` closes that hole. Records are cryptographically signed and key-pinned by the wallet (`verifyOpenHandleSignature` and `verifyOpenHandlePin`). If a compromised server tries to substitute an unauthorized destination, Vase sees the broken signature or pin mismatch and refuses to pay silently.
- **Private by default with stealth payment codes:** Publishing a static address on your handle lets anyone on Earth watch every dollar you ever receive. In Vase, an `open-handle/1` record resolves to a **Type-2 stealth payment code** (`xpi1z...`). Every sender derives a fresh, one-time on-chain address automatically. Public handle, private balance.

## Built for More Than One Chain

Just like `browser-connect/1` and LRC-1, `open-handle/1` is not a walled garden. The record format resolves payment destinations across chains so one human-readable handle can outlive any single app or network.

Sending money to a friend should feel like sending an email. It should not require renting your name from a squatter or trusting a bank not to freeze your username.

*Try handles live in [Vase Wallet](https://wallet.lotus.net/) or inspect the protocol docs at [lotus.net/developers/](https://lotus.net/developers/).*
