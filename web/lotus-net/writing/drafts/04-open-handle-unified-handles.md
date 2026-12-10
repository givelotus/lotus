# Open Handle (`open-handle/1`): Paying `@alice` Without Name-Squatters or Custodians

Try reading a 62-character `xpi1...` address over the phone to split dinner. Nobody is going to do it.

Cash App and Venmo won everyday payments for one reason: paying `@alice` takes two seconds. When crypto tries to copy that, it almost always crashes into one of two ditches. In a custodial silo, one company controls the username database and can freeze your handle or shut down next year. In a speculative on-chain registry, bots squat every common first name in the first ten minutes and charge ordinary people rent forever.

This is a solved problem. The open internet solved federated human-readable naming forty years ago with **domain-scoped addressing (`alice@example.com`)**.

Yes, a domain name still costs roughly ten dollars a year at a registrar. That is an honest trade. You pay ten dollars a year for a domain you control, and you can hand out handles to your family, church, or business without asking a crypto protocol for permission or paying a squatter for `mom@yourfamily.org`.

## Where Existing Crypto Handle Schemes Break

Crypto already tried gluing domain names onto payments, and left the security half-finished.

Lightning Address fetches unsigned JSON from a web server. Hack that server and swap Alice's destination for yours, and you steal every incoming payment silently. BIP-353 moves records into DNS, which helps, but it depends on DNSSEC and still relies on whoever controls the DNS zone.

We built `open-handle/1` (published in `@givelotus/open-handle` and wired into Vase) so a compromised host cannot rewrite where your money goes.

## Signed, Key-Pinned, and Static-Host Ready

An `open-handle/1` record is a small JSON document signed directly by the owner's identity key (BIP-340 Schnorr, Ed25519, or ECDSA). You can serve it from a live directory, discover it over DNS-over-HTTPS, or drop a plain static file at `/.well-known/handles/alice.json`. You do not need to run a custom server.

In Vase, bare handles like `@alice` resolve against a default domain you choose (such as `alice@lotus.net` if you want zero setup). You can also pay `alice@yourfamily.org` or a shop's root handle like `bakery.example` directly. Even when a third party hosts the file, your signing key stays in your wallet.

When Vase resolves a handle, it verifies the signature and pins the owner's identity key on first contact (Trust On First Use, the same model SSH uses). Records also carry a monotonically increasing sequence number (`seq`) and support signed key rotation and tombstones.

Be clear about the trade-off: TOFU cannot protect a brand-new lookup if the host was already compromised before you ever paid Alice. For a large first payment, verify the key out of band. After first contact, a hacked web server or rogue host cannot silently redirect your money or roll you back to an old address. Vase catches the broken signature, sequence rollback, or key mismatch and stops the payment cold.

## Public Handle, Private Balance

Publishing a static address on your handle is a privacy disaster. Anyone who knows your username can watch every dollar you ever receive.

In Vase, an `open-handle/1` record resolves to a **Type-2 stealth code** (`xpi1z...`). That reusable payment code lets every sender derive a fresh, one-time on-chain address automatically. Anyone can read your handle, while nobody can trace your balance or transaction history.

## One Handle Across Chains

`open-handle/1` is not a Lotus walled garden. One signed handle record can publish payment destinations across multiple chains, so your human-readable name can outlive any wallet or network.

Sending money to a friend should work like sending an email. It should not mean renting your name from a speculator or trusting a company not to freeze your username.

*Try handles live in [Vase Wallet](https://wallet.lotus.net/) or inspect the protocol docs at [lotus.net/developers/](https://lotus.net/developers/).*
