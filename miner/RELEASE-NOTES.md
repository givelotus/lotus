# Lotus GPU Miner Release

Pre-built standalone binaries for the Lotus (XPI) GPU miner with automatic
**OpenCL → wgpu (Vulkan / DirectX 12 / Metal) → CPU** backend fallback.

## What's new in 0.4.4

- **A message in the blocks you find.** `--message "Let there be light."`, a
  `message` line under `[v2]` in `config.toml`, or the Block Message field of
  the desktop miner asks the pool to write that text into the coinbase of a
  block found on your jobs, where the explorer shows it. A message is at most
  1,024 bytes of UTF-8. The miner shortens a longer one between characters and
  says so, and it says when the pool does not support messages. The testnet
  pool supports them from node release 20.0.2. The mainnet pool does not yet:
  on mainnet the miner mines as before and reports that the message was not
  written.

## What's new in 0.4.3

- **Mainnet is the default network** (since 0.4.2). With no `--network`, no `--pool-url` and
  no saved setting, the miner now mines to `https://mainnet.lotus.net`. Pass
  `--network testnet` (or click **Testnet** in the GUI) for the testnet. A
  `network` or `pool_url` already saved in your `config.toml`, and the pool URL
  the GUI saved, are kept: an existing install with `network = "testnet"` in
  `config.toml` stays on the testnet until you change that line.
- **A payout address the pool cannot pay is refused before mining starts.** The
  pool pays you in the block it builds, so it needs an ordinary receive address
  for its own network: `xpi1p...` on mainnet, `txpi1p...` on the testnet. The
  CLI and the GUI now check the address before opening a GPU or contacting the
  pool, and stop with a sentence that says what is wrong: a wallet payment code
  (`xpi1z...`), an address for the other network, or a typo.

## Included archives

- **Linux (`x86_64-unknown-linux-gnu`)**: `.tar.gz` archive with `lotus-miner-cli`
  (and `lotus-miner-gui` when built), statically linked against the Khronos
  OpenCL ICD loader (Apache-2.0) and `rustls` (no OpenSSL or `ocl-icd` package
  required). Built against Ubuntu 22.04 (glibc 2.35) for compatibility with
  current Ubuntu LTS and Debian stable.
- **Windows (`x86_64-pc-windows-gnu`)**: `.zip` archive with `lotus-miner-cli.exe`
  (and `lotus-miner-gui.exe` when built), statically linked against the Khronos
  OpenCL ICD loader (Apache-2.0) and `rustls` so the binary launches cleanly even
  on systems without `OpenCL.dll` installed.
- **macOS (`aarch64-apple-darwin`)**: Developer ID signed and notarized `.dmg`,
  `.zip` and `.tar.gz` archives for Apple Silicon.
- **Checksums**: `SHA256SUMS` covers every release archive.

## Quick start

1. Download the archive for your platform and verify its checksum against `SHA256SUMS`.
2. Unpack the archive and run a 10-second GPU benchmark:
   ```sh
   ./bin/lotus-miner-cli --bench 10
   ```
3. Mine to the public pool (`https://mainnet.lotus.net` by default; pass
   `--network testnet` or click **Testnet** in `lotus-miner-gui` for
   `https://testnet.lotus.net`), or point `--pool-url` at any Lotus node or pool
   by URL, DNS name, or IP address:
   ```sh
   ./bin/lotus-miner-cli --mine-to-address YOUR_XPI_ADDRESS
   ```
4. Follow the included one-page `README.md` for full CLI, GUI, and configuration
   examples.

## Notes

- Use `--device auto|opencl|wgpu|cpu` (default `auto`) to select or force a
  mining backend. At start-up, the miner prints the chosen backend, GPU name,
  and measured hash rate.
