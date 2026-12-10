Every Lotus block divides its coinbase reward into three parts: roughly 50% goes to the Proof-of-Work miner, 25% goes to the selected Snowstorm validator, and 25% goes to the protocol treasury.

Miners and validators enforce the treasury split through soft block-parking (`TreasuryPolicy`). A block that pays the wrong treasury script gets parked by the quorum instead of finalized. Because Snowstorm validators decide which treasury policy the network enforces, stake holders have a direct voice in where that 25% goes.

## Keep the default treasury address

Before we cover the override flags, let us be direct about our recommendation: **keep the default treasury address**.

The core team has spent years building Lotus from the ground up, writing the node, the Snowstorm finality engine, the Chronik indexer, the compiler, the SDKs, and the wallets. Funding that work through the protocol treasury is how Lotus stays independent of venture capital and corporate sponsors. Unless you have a concrete reason to redirect your vote, leave `-avalanchedefaulttreasury=1` enabled.

## Default treasury template for core development

`lotusd` includes a built-in treasury template for core development using a **70% / 30% split** across its configured treasury outputs.

On pre-mainnet networks, those outputs are currently placeholder deterministic scripts defined in `chainparams.cpp`. Before mainnet launch, those placeholders will be replaced with the finalized **Lotus Foundation mainnet multisig** scripts in the genesis configuration.

## Why treasury voting exists at all

If we recommend keeping the default, why build treasury voting into the protocol in the first place? There are two practical reasons, and both come from hard lessons in cryptocurrency history.

1. **Escape hatch against capture.** Institutions can drift. If the Lotus Foundation ever became corrupt, got captured by outside interests, or stopped serving the ecosystem, validators should not have to beg for a hardfork or abandon the chain. Stake-weighted voting gives the network a built-in way to redirect treasury funding without splitting the currency.
2. **Clean key rotation without scheduled hardforks.** In earlier Proof-of-Work chains, changing a multisig key or rotating treasury signers meant waiting for a 6-month scheduled hardfork. Those recurring hardforks destabilized the ecosystem and broke wallets and infrastructure, turning routine maintenance into political crises. With Snowstorm treasury voting, rotating treasury keys is a smooth policy update rather than a network-wide upgrade event.

Authority in a monetary protocol should always be questionable. Giving validators a clean way to rotate or replace the treasury keeps the Foundation accountable and keeps key management boring.

## Configure treasury flags in `lotusd`

`lotusd` exposes three daemon flags for treasury policy enforcement and voting:

```ini
# Enable treasury policy enforcement (default: 1)
avalanchetreasury=1

# Vote for the built-in default developer treasury (recommended, default: 1)
avalanchedefaulttreasury=1
```

If you need to vote for one or more custom treasury addresses instead of the built-in default, disable `-avalanchedefaulttreasury` and specify `-avalanchetreasuryaddress=<addr[:weight]>` (repeatable for weighted splits):

```ini
avalanchetreasury=1
avalanchedefaulttreasury=0
avalanchetreasuryaddress=xpi1qexampleaddressone...:70
avalanchetreasuryaddress=xpi1qexampleaddresstwo...:30
```

Flag summary:

- `-avalanchetreasury=<0|1>` turns treasury policy checks on or off for Snowstorm block parking.
- `-avalanchedefaulttreasury=<0|1>` tells your validator to back the built-in default treasury.
- `-avalanchetreasuryaddress=<addr[:weight]>` sets an explicit payout address and optional integer weight when overriding the default. Repeat the flag to split your vote across multiple addresses.

## Current tooling status and how to verify payouts

Per-proof treasury-slate RPCs (for inspecting individual validator slates over JSON-RPC) are still being finalized. In the meantime, you can verify exact active treasury payouts directly on-chain and through the Explorer API.

Inspect any block's coinbase outputs with `getblock <hash> 2`:

```bash
HASH=$(lotus-cli getbestblockhash)
lotus-cli getblock "$HASH" 2 | jq '.tx[0].vout'
```

You will see the miner payout, the 25% staking reward output, and the 25% treasury outputs right in transaction `0`.

If you run or query a Lotus Explorer instance, you can also check treasury payout totals from `/api/v1/explorer/stats`:

```bash
curl -s http://127.0.0.1:4192/api/v1/explorer/stats | jq
```

That endpoint reports live chain and payout summaries so you can confirm that blocks on your network match the expected treasury policy.
