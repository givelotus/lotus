# Temporary Lotus wallet VM

The temporary instance is `lotus-v2-vase-preview` in project `lotus-network`,
zone `us-central1-a`. It uses a Tau T2A Arm VM, Debian 12 and a 20 GB boot disk.
The daemon's datadir persists under `/var/lib/lotus-vase` on that disk. The VM has
no external IP or service account. SSH flows through IAP. RPC and Chronik listen
on VM loopback on ports 19443 and 19444. Use an authenticated SSH port-forward to
reach these endpoints from the wallet gateway. Keep the node's RPC cookie behind
that boundary.

`bootstrap.sh` installs the checked Linux Arm64 binaries, their matching runtime
libraries and the systemd daemon unit. Use a directory with `lotusd`,
`lotus-cli`, `SHA256SUMS` and `lib/` from the retained ARM qualification.
Candidate source is `cfd7fad8d4173ea80b5260e8711e61bd30459e20`,
tree `2b0869bcf39438b201209d242c2e2091ba0833dd`.
The active volume uses regtest genesis
`1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe`
and the independently recorded block-one RPC checkpoint
`7d3258b8395fddabfc00c110883fa9e9dff19a779d7788db7b50e2b9f1e9cc2a`.
Record any future instance as a new checkpoint.

For the idle timer install `mine-if-stale.sh` to
`/opt/lotus-v2-vase-preview/` and the two units to `/etc/systemd/system/`.
Write the verified block-one hash to `/etc/lotus-vase-preview/checkpoint`.
Enable `lotus-vase-mine.timer` after testing direct sends with controlled
block generation. The job checks the tip every 30 seconds and requests one
block after 45 idle seconds, capped at 10,000 attempts. Stop the timer when
testing pending states or upgrading the node.

A peer-facing seeder requires a separate service and datadir using the agreed
testnet profile, a known consensus-compatible peer, and an ingress rule
limited to the chosen Lotus P2P TCP port on that service. This regtest daemon
has peer networking disabled deliberately. RPC and Chronik stay on loopback.
A reachable seed peer provides an address for peers to connect to. A DNS
seeder additionally needs peer discovery infrastructure and DNS delegation.

Use independent service users and loopback bindings for additional small
services. Keep units and their configuration here before rollout. Stop the
instance when the review window ends. Preserve or snapshot the boot disk
before deleting the instance if the chain receipts still matter.

## Verified review session

The reviewer workstation uses loopback ports 42757 and 42758 forwarded to
the VM through IAP, Vase at port 42759 and the explorer at port 42760.
Use `VASE_LIVE_OUT_DIR` to keep this wallet build separate from the
local regtest build. After the daemon restarts, refresh the local protected
copy of its RPC cookie through IAP before rechecking wallet readiness.

The unpacked Chromium review launcher is produced by
`VITE_VASE_LIVE_PORT=42759 node scripts/package-live-launcher.mjs` from
`wallets/vase-web`. It opens the network-connected wallet in a full browser
tab. Reuse the same browser profile to reuse the same encrypted vault.
The launcher requests no extension permissions. Browser Connect site
requests and cross-origin wallet linking are separate from this launcher.

The live browser suite began in that launcher. It created and funded a
wallet, checked cancel behavior, then signed, broadcast and mined two
transactions. RPC and Chronik independently confirmed both 287-byte
payments and their 287-atom fees. The activity view reopened the first
receipt after reload. The transaction IDs below are in explorer wire order.

| Test XPI | Height | Transaction ID |
| --- | --- | --- |
| 1.234567 | 309 | `b9633c31726737aa0f9e3392feda496b8d18eb7db952fd66fc0dca5843f258e4` |
| 2.345678 | 310 | `6d9fd53b5c4ed30b9a36b37412b2e9f5a3cedeb726b1e65e47ad7f174049be56` |

The first transaction remained indexed after a daemon service restart on
the same disk. RPC and Chronik matched the same instance checkpoint.
Chromium reported no PWA installability errors in a persistent profile,
and the service worker cache contained only shell assets.

The idle timer was enabled after the restart check. It advanced the tip
from 310 to 311 while preserving the same wallet checkpoint.
