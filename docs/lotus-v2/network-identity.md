# Lotus V2 network identity

The table records the initial reconciliation. Read the [generated registry](network-profiles/v1.json) for the active profiles.

| Identity | Genesis in RPC display order | Genesis in Chronik native order | Signing ChainID | CAIP-2 |
| --- | --- | --- | --- | --- |
| Regtest at `0464de78596d` | `1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe` | `fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419` | 32 zero bytes | `bip122:1974af31d01f0a6fdc73ce1d3cd26074` |
| Proposed devnet `lotus-v2-devnet-20261015-absolute1` | `b585aa892e1c53863bcb5810074a187fc8dc3b0c12e81e015b4b73a7f88c8e15` (proposed C04 RPC display) | `b585aa892e1c53863bcb5810074a187fc8dc3b0c12e81e015b4b73a7f88c8e15` (spec digest) | `00fee6074719a08dda1bfca8e1d3c9831338af36f493626348ff935551466b80` | `bip122:b585aa892e1c53863bcb5810074a187f` (proposed) |
| Former Browser Connect row | Unspecified | Devnet prefix `b585aa89…` | Regtest's 32 zero bytes | The mixed pairing and the `bip122:xpi-regtest` alias are rejected. |

## Profile definitions and byte order

The [version 1 profiles](network-profiles/v1.json) pin regtest to
`0464de78596d78db30c769b09f7241ad15a99eb5`. Its native address HRP is
`rxpi`. The profile describes ordinary regtest at that revision. Other
private builds and indexed-fee regtests need their own bindings.

The [development profile](development-profile.md) defines the proposed
devnet signing ChainID, consensus parameters and genesis and has no deployed
daemon at this pin. The digest can be independently re-derived from the
profile's parameters and genesis header. Its proposed RPC hex follows
[C04](consensus.md#2-encoding-contract-d01). The proposal leaves the native
address HRP and RPC network selector unassigned pending implementation and
owner approval.

Use `bip122:` followed by the first 32 lowercase hexadecimal characters of
RPC `getblockhash(0)`. Compare the full 32-byte genesis in both APIs. At this
regtest pin the Chronik block hash and explorer binding use native bytes and
RPC uses reverse-byte display. Reverse whole bytes once at that boundary.
The signing ChainID is an independent 32-byte signing-domain value. Decode
its hex directly in both APIs. This follows the
[CAIP-2 format](https://standards.chainagnostic.org/CAIPs/caip-2) and
[bip122 resolution method](https://namespaces.chainagnostic.org/bip122/caip2#resolution-method).

**Owner ratification.** Adopt the distinct devnet consensus profile, including
its exact genesis and nonzero signing ChainID. Confirm its native address HRP
and RPC network selector. For the new devnet, use digest-order RPC display per
C04. If the owner instead chooses the pinned daemon's legacy RPC display for
devnet, that API would return `158e8cf8a7734b5b011ee8120c3bdcc87f184a071058cb3b86531c2e89aa85b5`
at height zero. The resulting CAIP-2 would be
`bip122:158e8cf8a7734b5b011ee8120c3bdcc8`, requiring a revised profile and
client update. Either API choice leaves the signing ChainID `00fee607…`.
Retire the combined row. An alias migration, if needed for a specific
consumer, requires a separately reviewed mapping with a verified full
identity. The published profile for signing validation accepts canonical
references only.

The profile document's schema is `lotus-v2/network-profiles/1`. Each entry
has a stable name. Both profiles specify native transaction version 7.
The Chronik index `profile_id` at the pinned revision
is `TaggedHash(HeaderBody, native GenesisBlockID)` and is pinned in the
regtest entry. It differs from the development profile digest and from the
signing ChainID. A change to the derivation or an index format upgrade needs
new admission evidence. Block 1 is an operator checkpoint for a particular
private chain instance. Enroll it only during trusted commissioning. A
volume reset invalidates the instance's checkpoint and wallet assumptions.
Chronik service epochs and snapshot generations identify runtime state.
They can advance or change on restart without changing network identity.

[Browser Connect](browser-connect.md#caip-2-chain-identification) must reject
a mismatch before granting capabilities or asking for approval. Verify the
request CAIP-2, exact genesis, signing ChainID and required instance
checkpoint via the trusted node and Chronik. Missing or stale evidence
denies signing. A matching diagnostic enables no extension signing for
either entry in the version 1 profiles. A future native-intent
implementation has its own capability and user approval requirements.

## Executable checks and evidence

Edit [profile inputs](network-profiles/inputs.json) to append a uniquely named
devnet revision with an explicit UTC genesis time. The
[genesis recipe](tools/development_genesis.py) derives the signing ChainID
from that name before building genesis. The generator emits the
[genesis artifacts](network-profiles/devnet-genesis-v1.json), registry and
vectors together. Applications import the generated registry and resolve
`active_profiles` at build time. Persist the exact profile ID in wallet
state and grants. Use the network name only to select a profile.

### Qualifying a public testnet

After owner approval and two-host qualification, append the verified
network to the optional `testnets` list in the profile inputs. Give it a
new ID in the form `lotus-v2-public-testnet-1`. The input must declare
`status: qualified-daemon`, `owner_approved: true`, and
`release_eligible: true`. Record the exact source commit and tree, daemon
SHA-256, native genesis, signing ChainID, observed Chronik profile ID, and
block-one RPC hash. Use the keys `source_commit`, `source_tree`,
`daemon_sha256`, `genesis_chronik_hex`, `signing_chain_id_hex`,
`chronik_index_profile_id`, and `block_1_rpc_hex`. The other required
fields are `rpc_network: test`, `native_address_hrp: txpi`,
`rpc_genesis_byte_order: native`, `native_transaction_version: 7`, and
`extension_signing_enabled: false`.

The generator checks that the Chronik profile ID derives from genesis and
rejects reused identities. It emits the latest qualified row as
`active_profiles.testnet` and retains earlier rows as retired. A reset
requires a new revision and preserves the previous block-one checkpoint.
Vase and the public explorer require the configured checkpoint to match
the canonical row. Approval and two-host qualification come from the
reviewed rollout evidence. The generator validates the record's
consistency.

### Running the checks

```sh
python3 -m pip install -r tools/lotus-v2-reference/requirements.txt
export PYTHONPATH=tools/lotus-v2-reference
python3 docs/lotus-v2/tools/generate_network_profiles.py
python3 docs/lotus-v2/tools/generate_network_profiles.py --check
```

For an incompatible devnet change, keep old inputs and append a new revision.
If consensus parameters change, introduce a versioned recipe and preserve
the old recipe's output. Review the generated diff, including the fresh
signing domain and the vector that refuses each retired identity. CI checks
the generated bytes and compares existing identity and consensus digests
against the pull request base. A reset gets a new daemon data directory,
index and operator checkpoint. Invalidate old grants and cached balances and
retain prior wallet records under the old profile for recovery.

The workflow's manually triggered restart job takes a reviewed Linux build
artifact from this repository and verifies both executable hashes before
running the isolated regtest smoke. A devnet stays draft and signing stays
disabled until its daemon implementation, owner-approved identity, and
equivalent live-volume qualification are available.

Run the [identity vectors](network-profiles/v1-vectors.json) and check the
pinned regtest node using its loopback ports and cookie file. Use the
hosted qualification runbook for the two-node public testnet checks.

```sh
docs/lotus-v2/tools/check_network_identity.py --vectors
docs/lotus-v2/tools/check_network_identity.py \
  --profile lotus-v2-regtest-0464de78 \
  --caip2 bip122:1974af31d01f0a6fdc73ce1d3cd26074 \
  --rpc-port 12604 --chronik-port 18442 \
  --cookie /data/lotus/regtest/.cookie \
  --checkpoint "$LOTUS_BLOCK_1_RPC"
```

Omit `--checkpoint` only to inspect the profile before its instance
checkpoint has been established. The checker reads RPC `getchainconfig`,
`getblockchaininfo` and `getblockhash`, plus Chronik protobuf `/block/0`,
`/block/1` when available, and `/blockchain-info`. It verifies the native
`/v2/status` snapshot and `/v2/explorer/v1/status` binding, readiness and
anchors. It exits nonzero on disagreement. Exact daemon source locations
are `src/kernel/chainparams.cpp`, `src/rpc/mining.cpp`,
`chronik/native/hosts/abc/abc_v2.cpp`,
`chronik/native/ext/lotus_v2/http/explorer_routes.cpp`, and
`chronik/chronik-proto/proto/chronik.proto` in the pinned revision.

Use the [smoke runner](tools/smoke_network_identity.sh) with the exact
binaries and a new empty directory. It starts at height 0, mines one native
regtest block, rejects the old alias, devnet reference and wrong block-1
checkpoint, stops the daemon cleanly, starts a new daemon over the same
directory and compares the receipts byte for byte. It also checks rejection
while the daemon is stopped and when a separate fresh volume lacks the
original block-1 checkpoint. The runner retains its
private temporary receipts and the caller's volume.

```sh
docs/lotus-v2/tools/smoke_network_identity.sh \
  /path/to/lotusd /path/to/lotus-cli /path/to/new-empty-volume
```

The [recorded run](network-profiles/regtest-0464de78-smoke.json) passed on
macOS arm64 using the original exact daemon and CLI. This established the
height-zero identity and preserved the mined block, both index anchors and
the full identity across restart. It also verified that extension signing
remains disabled in the profile. Eleven focused C++ daemon and native
Chronik tests passed. Linux/amd64 qualification remains open.

## Linux/amd64 daemon and Chronik deployment contract

1. Build on Linux/amd64 from daemon commit
   `0464de78596d78db30c769b09f7241ad15a99eb5`, tree
   `a304ef76fb0082c41de5e3339a88879aa14f823e`. The exact tree has no Git
   submodules, and includes the native Chronik and MDBX sources. The current
   parent checkout's daemon pin is a separate candidate. Use a reviewed
   Linux/amd64 toolchain image by digest and record the exact C++20 compiler,
   standard library, CMake, Ninja, and configured dependency versions. See
   the exact daemon tree's `doc/build-unix.md` and `doc/dependencies.md`.
   Record source, toolchain and all build flags before building. Build both
   binaries from that checkout. If a Linux compatibility patch is required,
   record its new source commit and tree and rerun admission. A patch's
   identity must be measured independently.

   ```sh
   test "$(git -C "$src" rev-parse HEAD)" = 0464de78596d78db30c769b09f7241ad15a99eb5
   test "$(git -C "$src" rev-parse 'HEAD^{tree}')" = a304ef76fb0082c41de5e3339a88879aa14f823e
   test -z "$(git -C "$src" status --porcelain)"
   cmake -S "$src" -B "$build" -G Ninja \
     -DCMAKE_BUILD_TYPE=Release -DBUILD_WALLET=OFF \
     -DBUILD_CHRONIK=ON -DCHRONIK_IMPLEMENTATION=native \
     -DBUILD_CHRONIK_PLUGINS=OFF -DCHRONIK_NATIVE_MDBX=ON
   cmake --build "$build" --target lotusd lotus-cli --parallel 4
   file "$build/src/lotusd" "$build/src/lotus-cli"
   (cd "$build/src" && sha256sum lotusd lotus-cli)
   ```

   Admit an immutable Linux/amd64 image by digest, with the two ELF hashes,
   build configuration, read-only copy of the matching checker and profile,
   and pre/post receipts. The exact revision configured on Debian bookworm
   amd64 with GCC 12.2, CMake 3.25.1, Boost 1.74, Protobuf 3.21.12 and
   OpenSSL 3.0.22. Compilation stopped at `src/lotus_v2/signing.h:233`
   because the header uses `std::function` without including
   `<functional>`. This run produced no Linux daemon or Linux restart
   receipt. Supply the locked toolchain digest and binary/image digests
   with a successful qualification run. The recorded macOS hashes apply
   to the macOS artifacts.

2. Run one foreground daemon under a dedicated non-root user with a
   restricted writable data mount at `/data/lotus` for blocks, chainstate, V2 state
   and both Chronik indexes. Preserve `regtest/indexes/chronik`, including
   its `v2_index` subdirectory. The pinned Chronik store opens schema 13. Use the same volume, ownership, image digest
   and config on restart. Cookie auth stays private to the daemon and
   loopback verifier. For the smoke test use a new empty volume and a private
   network namespace or pod. Example `lotus.conf` for the pinned regtest

   ```ini
   regtest=1
   server=1
   networkactive=0
   listen=0
   connect=0
   dnsseed=0
   discover=0
   chronik=1
   chronikpubliconrpcport=0

   [regtest]
   rpcbind=127.0.0.1
   rpcallowip=127.0.0.1
   rpcport=12604
   chronikbind=127.0.0.1:18442
   ```

   Start with `lotusd -conf=/etc/lotus/lotus.conf -datadir=/data/lotus -printtoconsole`.
   If the explorer runs separately, give it a restricted read-only proxy to
   approved Chronik routes after admission. Keep RPC off Services and ingress.

3. Use an exec readiness gate in the daemon's network namespace. Pass the
   locally enrolled block-1 hash as `LOTUS_BLOCK_1_RPC` in the command above.
   Hold service traffic on any failure or unready index. Retain the receipt
   for a quiet, stable tip. Drain traffic and stop with
   `lotus-cli -regtest -conf=/etc/lotus/lotus.conf -datadir=/data/lotus -rpcport=12604 stop` or forward
   SIGTERM and wait for clean exit. Recreate the container or pod with the
   same PVC. Require the full readiness command to pass again with
   `--match-receipt /path/to/before.json` before serving traffic. Do not use
   reindexing or a fresh volume to make the restart check pass. Retain the
   failed admission output if the original volume will not open.

4. The proposed devnet needs a reviewed daemon, real RPC and Chronik
   measurements, a fresh-volume and persistent-volume qualification run,
   and owner ratification before it can be admitted. The pinned daemon's
   ordinary regtest is the only profile qualified by this run.
