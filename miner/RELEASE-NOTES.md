# Lotus GPU Miner Release

Pre-built standalone binaries for the Lotus (XPI) GPU miner with automatic
**OpenCL → wgpu (Vulkan / DirectX 12 / Metal) → CPU** backend fallback.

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
- **Checksums**: `SHA256SUMS` covers every release archive.

## Quick start

1. Download the archive for your platform and verify its checksum against `SHA256SUMS`.
2. Unpack the archive and run a 10-second GPU benchmark:
   ```sh
   ./bin/lotus-miner-cli --bench 10
   ```
3. Mine to the public pool (`https://testnet.lotus.net` by default; pass
   `--network mainnet` or click **Mainnet** in `lotus-miner-gui` for
   `https://mainnet.lotus.net`), or point `--pool-url` at any Lotus node or pool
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
- macOS (Apple Silicon) builds are not produced by CI yet because no macOS
  build agent is provisioned; macOS users can build locally from `miner/` with
  `python3 scripts/package.py`.
