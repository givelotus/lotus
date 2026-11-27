# Browser Connect receiving addresses for recurring rewards

Proposal for review. The method is optional and can be added under the existing `lotus-connect/1` envelope. First consumer is a Lotus account that optionally receives subscriber rewards. An email subscription remains available without a wallet.

## Request and response

After an explicit user gesture and a chain-bound handshake, the site sends:

```ts
{
  protocol: "lotus-connect/1",
  id: "<request id>",
  method: "wallet_requestRewardAddress",
  caip2: "<exact requested chain>",
}
```

On approval the wallet returns the same request ID and a result:

```ts
{
  caip2: "<exact approved chain>",
  address: "<native spendable receiving address>",
  scope: "origin" | "wallet",
}
```

The requesting website can retain the address and pay it later. The wallet chooses the scope. An origin-scoped address is stable for the approved site and isolated from other sites. A wallet-scoped address can be reused across sites on the same chain, and the approval must explain that the recipients of that address can correlate it. Neither scope makes the address a sign-in identity or proves control of an email. A retry under the same scope and wallet should return the same address. Wallets can offer explicit rotation and keep old receiving keys discoverable. Sites replace the stored destination only after fresh user approval.

The wallet displays the browser-verified site origin, selected chain and receiving address before disclosure. Handshake messages expose only supported methods and networks. The result gives the site no spending capability, account key, transaction history, or balance. A disconnected link removes the site's permission to request again and stops future rewards after the site processes it. Funds sent to an old address still belong to whoever can spend from it.

## Seed recovery

A wallet implementing this method MUST derive an address it can monitor and spend from after recovery using the same seed and documented, versioned derivation context. Chain, the native signing domain and the wallet's account identifier belong in that context. A site-scoped scheme also uses the canonical browser-verified origin, including its port when nondefault. A test instance requires its exact pinned network profile and checkpoint. Wallets should preserve enough recovery metadata or provide an explicit way to rediscover linked origins after seed restore. A seed alone cannot enumerate an unknown set of site origins.

The site cannot check how an address was generated. Cross-wallet restoration requires matching derivation, address policy and context. Qualification uses a fresh wallet restore and verifies the same address, a funded output, and a successful spend under the same profile.

## Account integration

A Lotus account can offer verified email and password sign-in, with passkey enrollment after the authentication provider and recovery flow are qualified. A signed-in subscriber explicitly chooses whether to link Vase. Store only the approved chain, receiving address, scope and consent state alongside the account mapping. Keep wallet keys on the device. A Browser Connect callback cannot replace independent account authentication. Unsubscribing or removing the wallet link stops future distribution.

The test matrix covers denied and locked wallets, unsupported method or chain, wrong checkpoint, origin substitution, repeat requests, cross-site scope, address replacement, seed restore and duplicate payouts. Implementation and compatibility review are pending.
