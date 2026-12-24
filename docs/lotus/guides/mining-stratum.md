# Stratum for Lotus: design

Status: design only, nothing implemented. It depends on P04 (header and mining) and
P01 (coinbase), and neither is frozen yet. Byte orders follow P04 and the daemon's
`getchainconfig.mining.pow` descriptor.

## What exists today

- No Stratum server or client exists anywhere. The miner has none, and in
  `phase6-legacy` the word appears only in vendored eCash files.
- The daemon has a built-in mining pool. It pays each accepted share once, in the
  coinbase of a later block the pool finds. It serves work over JSON-RPC
  (`getminingjob`, `submitminingshare`) and over local HTTP (`/pool/jobs`,
  `/pool/submit`, `/pool/stats`). The GPU miner on branch `miner/v2-network` uses the
  RPC pair. See [mining.md](mining.md).

## Why the Bitcoin extranonce does not carry over

Bitcoin Stratum sends the coinbase in two halves. The miner puts
`extranonce1 || extranonce2` between them, hashes the coinbase, and folds it up a
Merkle branch to rebuild the header. In V2 this does not work:

1. **Changing the coinbase changes the state root.** `CoinbaseData` (P01) is the
   intended extranonce field. But changing it changes the coinbase TxID and TxHash.
   The coinbase outputs are coins keyed by that TxID, so `state_root` changes as well,
   not just `tx_root`. The daemon recomputes the state root from the template's UTXO
   tree on every coinbase change (`ComputeV2StateRootFromTemplate`). A remote miner
   would need that tree, and a miner must never invent a state root.
2. **It isn't needed anyway.** P04's recursive header lets a miner hash without seeing
   the header body:

   ```text
   WorkHash = H_headerwork(bits:u32 || time:u48 || nonce:u64 || BodyHash)
   BlockID  = H_blockid(prev_id || WorkHash)
   ```

   `BodyHash` already commits to the ChainID, version, size, height, `tx_root` and
   `state_root`. Given `prev_id`, `bits`, `time` and `BodyHash`, a miner can search
   nonces but cannot change anything the pool pays out on.

So V2 Stratum is **header-only**. The pool builds the full block, including
per-worker `CoinbaseData` and payouts if it wants them. It sends the miner 82 bytes of
hashing input plus a nonce prefix.

## Search space

The 64-bit nonce is split, as `getminingjob` already splits it:

| Bits | Owner | Stratum name |
|---|---|---|
| 63..40 (24 bits) | pool, one value per connection | `extranonce1`, 3 bytes |
| 39..0 (40 bits) | miner | `extranonce2`, 5 bytes |

2^40 nonces take 550 s at 2 GH/s (measured on an M5 Max) and 1.1 s at 1 TH/s.
The miner can also roll `time` (next section), which costs nothing extra: time is
part of `Work`, so `BodyHash` stays the same. Each new second gives a fresh 2^40
nonces. A miner that runs out within one second needs a new job, or several
connections with different prefixes.

## Messages

JSON-RPC 1.0 over line-delimited TCP, as in Stratum v1. Wherever a field below is
called a raw byte string, it is in header byte order: hex-encode the bytes as they
appear in the header, with no reversal.

**`mining.subscribe(user_agent)`** returns `[[["mining.notify", sub_id]], extranonce1, 5]`.
`extranonce1` is 6 hex digits: the 24-bit prefix as a big-endian integer.
`extranonce2_size` is always 5.

**`mining.authorize(worker, password)`**. `worker` is a native address (`xpi1…`,
`rxpi1…` on regtest), optionally followed by `.rig`. This is the same rule the
built-in pool uses for `worker_id`.

**`mining.set_target(target)`**. `target` is the share target as 64 hex digits of a
big-endian integer, exactly as the daemon prints targets (`targetbyteorder: "big"`).
A miner reverses it to get the raw little-endian bytes it compares BlockID with.
Use `set_target`, not `set_difficulty`, because V2 has no agreed "difficulty 1"
constant.

**`mining.notify(job_id, prev_id, body_hash, bits, time, chain_id, clean_jobs)`**:

| Param | Encoding |
|---|---|
| `job_id` | opaque string, at most 32 characters |
| `prev_id` | raw 32 bytes, header bytes 0..32 |
| `body_hash` | raw 32 bytes, as `getminingjob.body_hash` gives it |
| `bits` | raw 4 bytes, header bytes 32..36 (little-endian u32) |
| `time` | raw 6 bytes, header bytes 36..42 (little-endian u48) |
| `chain_id` | raw 32 bytes; must equal `getchainconfig.chain.chainid` |
| `clean_jobs` | bool; true means the tip changed, so drop all older jobs |

`bits` and `time` are sent as raw header bytes, not integers. That way the miner
copies all 18 `Work` bytes without converting anything. `chain_id` isn't hashed
here, since it is already inside `body_hash`. It is sent so a miner refuses to start
on the wrong network. The miner checks that its share target is not harder than
the target decoded from `bits`.

**`mining.submit(worker, job_id, extranonce2, time, nonce)`**:

- `extranonce2` is 10 hex digits: the low 40 nonce bits as a big-endian integer.
- `time` is the raw 6 time bytes. It is either the job's `time` or a rolled value.
- `nonce` is the full nonce as 16 hex digits, big-endian integer, `0x` prefix
  optional. It must equal `extranonce1 << 40 | extranonce2`. The redundancy is
  deliberate: it turns a byte-order slip into a reject the pool can name, instead of
  a silent high-hash.

The pool rebuilds `Work` with the nonce written **little endian** into header
bytes 42..50. It then computes BlockID and accepts the share when
`BlockID <= share_target`, with BlockID read as a little-endian integer. If the
share also meets the network target, the pool serializes the full block and submits
it.

Error codes follow Stratum convention: 21 job not found (stale), 22 duplicate,
23 low difficulty (`high-hash`), 24 unauthorized, plus 25 prefix mismatch and
26 time out of range.

## Time rolling

The pool accepts a rolled `time` when `time > MTP(parent)` and when it is at most
the job time plus `max_roll` seconds. `max_roll` is announced in `mining.subscribe`
and defaults to 60. P04 hasn't frozen the network's future-time rule (FUTURE_SKEW is
open), so pools should keep `max_roll` well under any skew they plan to adopt. The
built-in pool's `submitminingshare` already takes an optional `ntime`. It applies it
without bounds today; see [miner-rpc-mismatch.md](../../../daemon/audit/miner-rpc-mismatch.md).

## Mapping to the daemon

A bridge is a thin proxy. Each `mining.notify` comes from one `getminingjob(worker)`
call: `prev_id` and `bits` are header bytes 0..36, `time` is bytes 36..42,
`body_hash` is the job's `body_hash`, `extranonce1` is `nonce_prefix`, and
`set_target` is `share_target`. Each `mining.submit` turns into
`submitminingshare(job_id, worker, "0x%016x" nonce, time)`. The daemon builds and
submits the block itself. The bridge has to keep one prefix per connection. Today the
daemon assigns a prefix per worker id, so two connections with the same worker id
would share a prefix; the bridge should give each connection a distinct
`worker.rig` suffix.

## Why it isn't implemented yet

A client on its own can't be tested without a server, and the server is pool or
daemon work outside the miner. The miner already uses `getminingjob` directly.
Implement Stratum when an outside pool needs it, or when the built-in pool's HTTP
endpoints need a TCP front end. The miner side is small, because its `SearchJob`
already takes a header, and a notify message gives everything a header needs except
the body fields. Those are covered by `body_hash`, which `v2_search` would take
directly in place of recomputing it.
