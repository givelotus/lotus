# Lotus V2 temporary testnet replacement · current private candidate

**Private AMD64 ordinary peering and payment qualification passed.
Public cutover unapproved.** This packet replaces no published asset.
The proposed prerelease coordinate is `lotus-v2-0.34.1-testnet.2`.
The existing seeded release and formal/mainnet qualification are separate.

| Input | Exact value |
| --- | --- |
| Daemon source | `3249a74ce93f5e5635b96e83fe430ad173a7f6bc` |
| Daemon tree | `2e6f2f1d5d88a336f164ce6ed893676286b30edf` |
| Seeded parent | `5808431583dd375f16b28db12c07e5cc0393ff9d` |
| Linux AMD64 daemon | `dedd87e309394c839a1ed7262d527381cc1a50fcafb4d5e5dd8450452f86b79d` |
| Linux AMD64 CLI | `a74c63ecfb5e2916d4fa073c065c25fcc40f98fcf4e45006927e4aa76ecce506` |
| Linux AMD64 seeder | `f608ab504aa310d92578ddcc371ebb13f5b538ee52b76a9fbb033c5ff2073e78` |
| AMD64 archive | `b94cb153a587e794f224816f702528a64620f3619cb5ec9d21cc72e3ac121c7e` |
| Versioned registry | `e9f24123a4cde2dc9bf55cab831b200afabc3032366250cfb9e5542fbb7bd1b7` |

[Private package and provenance](../../../lotus-private-release-evidence/testnet-tonight-artifacts.V4eskg/package-amd64/build.json)
· [Archive and registry checksums](../../../lotus-private-release-evidence/testnet-tonight-artifacts.V4eskg/package-amd64/SHA256SUMS)
· [Independent source review](../../../lotus-private-release-evidence/testnet-repair-review.rSa88U/review.md)

Website and app workers can use the exact replacement source and
temporary-profile registry for fixture preparation. The provisional profile
ID is `lotus-v2-testnet-placeholder-a6d79759-stake-trial` and the address
prefix is `txpi`. RPC genesis
`00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873`
is reverse-native relative to Chronik genesis
`73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000`.
Signing ChainID is
`5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b`.
CAIP-2 stays `bip122:00000000847b57404820e16c3f539f35`.
The previously commissioned seed checkpoint is
`000006ca2b782e0062ce50dc8c17e75fdf523b1ab885e7f6d7529169d8974ea8`
in RPC display order. That historical host receipt belongs to the
earlier binary. Keep the existing testnet hostname and checkpoint as
provisional fixture inputs pending a matching running-binary attestation.
Keep Browser Connect signing disabled.

The deployment lane identified separate metadata and unit pins that both
need updating. No provider state, DNS records, seed data, tags or assets
were changed by this work. Do not claim native token functionality,
formal quorum, or sustained throughput from the ordinary software
gate. [Exact local runbook](../../../lotus-private-release-evidence/testnet-seed-replacement.YKFOgI/HANDOFF.md)

[Exact ordinary-peer, native Chronik and rollback qualification](../../../lotus-private-release-evidence/testnet-tonight.pqwfNS/AMD64-QUALIFICATION.md)

The exact candidate opened and restarted a disposable copy of the
stopped `.1` testnet observer volume at height 104. RPC and Chronik
preserved the historical checkpoint and payment. A separate preserved
copy passed offline rollback with the old binary. The real seed disk
has a different commissioned checkpoint and still requires a private
canary and live attestation. [Upgrade and rollback proof](../../../lotus-private-release-evidence/testnet-tonight.pqwfNS/seed-upgrade.Qh2JMk/upgrade.log)

The live commissioned VM identity and retained startup metadata
were verified through approved Lotus ADC. Read-only preview plans
from the protected current state limit each step to the dedicated
TCP 11605 rule or the VM startup script respectively. The previews
did not change the seed. The replacement must be staged and
attested with the commissioned checkpoint while ingress is held.
[Protected plan summary](../../../lotus-private-release-evidence/testnet-tonight.pqwfNS/PROTECTED-PLAN-REVIEW.md)

ARM64 exact package SHA-256
`379e61bf60ef6ac2e13fa7fdaab90c9c7a456d4c76e60ce2b939ebc81d5c0877`,
daemon `dce64222468ed4c5ac9f9fb054590dcba36ce19fe316de917f652dabd3d55a48`.
Its registry is byte-identical to AMD64. Both architectures now
passed private ordinary peering and payment tests. Production
testnet qualification still uses the actual commissioned seed canary.
[Current handoff](../../../lotus-private-release-evidence/testnet-tonight.pqwfNS/TONIGHT.md)

## Explorer private compatibility

Exact private Explorer app source `6201d9d783f840c66ac1c1ab59174153d3bf551f`
read and rendered the existing signed V7 payment from the exact AMD64
`.2` daemon through the normal pinned Explorer proxy in Chromium and
WebKit. Both rendered 2 XPI in block 102 and three confirmations at tip
104. The fee was unavailable in the Explorer view. An incorrect block-one
checkpoint returned a no-store 503 and stopped the upstream payment
lookup. The standalone test used a disposable copy of the stopped
qualification volume and shut down. This fixture's AMD64 block-one RPC
hash is `00002eba4c2a9ede94f353c95fb6ac4415dafafcf5aacee69481fa87c10a6bcb`.
Use the exact staged registry plus the checkpoint of the particular
instance. The commissioned seed's earlier block-one hash above is a
separate instance and still needs the running candidate attestation.
[Browser and proxy proof](../../../lotus-private-release-evidence/wave15-testnet-app.ppaHMT/explorer/PROOF.md)

## Vase Web private status compatibility

Exact private app integration `6157dc4924daffa18f7de05f1cad0659d9ec19a9`
contains the byte-exact staged registry in the private Vase Web selector.
On two isolated copies of the AMD64 fixture, both running `.2` binaries
reported one peer and agreed on the height-104 tip and block-one checkpoint.
Chromium and WebKit opened the status page and followed its keyboard link
to that same block in Explorer. The wrong checkpoint was refused and
Browser Connect and broadcast returned 404. Hosted mode declined the
provisional profile even with payments requested. Dart V1 uses its
legacy chain. [Private Vase runtime and disposition](../../../lotus-private-release-evidence/wave15-testnet-app.ppaHMT/vase-native/PROOF.md)

## Vase Dart V2 private watch-only compatibility

Exact private integration `1c480df2484bf391e32bf7046852657d5acbfee9`
accepts the exact `.2` profile through compile-time `VASE_V2_NETWORK=testnet`
and `VASE_V2_PROFILE=lotus-v2-testnet-placeholder-a6d79759-stake-trial`,
with a loopback Chronik endpoint and a separately enrolled `VASE_V2_BLOCK_ONE_RPC`.
Chromium watched the same `txpi` recipient against a copy of the exact AMD64
`.2` chain above. It displayed 2 XPI and confirmed the same native transaction
ID in block 102. Keyboard address copy matched the full address. A valid
foreign `rxpi` address, RPC-order transaction ID, and a different checkpoint
failed the applicable reads. The testnet mode is watch-only. The registered
daemon source is profile metadata and the private proof separately attests
the running executable. [Dart V2 proof and rerun](../../../lotus-private-release-evidence/wave16-dart-profile.Mliv1a/native/PROOF.md)

### iOS simulator follow-up

Native iOS debug simulator archive SHA-256
`fafbe9dbbfaa631e53007d632142c934fde995eaaf4f92528683682580688f66`
from the same Dart candidate passed the installed app's 2 XPI balance,
block-102 receipt and exact `.2` identity checks. The app's Copy address
action yielded the exact `txpi` address from the simulator's pasteboard.
The synthetic pasteboard preseed did not settle. The proof covers a
simulator and an isolated read-only daemon. Android build and device
qualification are pending. [iOS proof and exact archive](../../../lotus-private-release-evidence/wave17-device.Ok0nCv/ios/PROOF.md)

## Explorer receipt recheck after block detachment

Exact app integration `255013c08903dbd0909bcd807778b56a0cd4f335`
adds Check again to a successful payment receipt. Native AMD64 `.2`,
the pinned proxy, Chromium and WebKit agreed through an intentional
block-102 invalidation and restoration on a disposable fixture. The
same ID returned 200, 404, 200. The confirmed result cleared while
unconfirmed and returned when its block returned. RPC showed the
transaction remained in the mempool during the 404. Independent tests
also verified a subsequent outage cannot resurrect an old receipt.
All 39 Explorer tests passed. A repeated browser run used a fresh
synthetic chain grown from genesis, after which its data was removed.
[Native proof](../../../lotus-private-release-evidence/wave18-explorer-fork.Rovfhz/native/PROOF.md) · [Fresh fixture recipe](../../../lotus-private-release-evidence/wave18-explorer-fork.Rovfhz/reset/RESET.md)
