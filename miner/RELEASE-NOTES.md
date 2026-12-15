# Lotus GPU Miner Release

Pre-built standalone binaries for the Lotus (XPI) OpenCL GPU miner.

## Included archives

- **Linux (`x86_64-unknown-linux-gnu`)**: `.tar.gz` archive with `lotus-miner-cli`
  (and `lotus-miner-gui` when built), statically linked against the Khronos
  OpenCL ICD loader (Apache-2.0) and rustls (no OpenSSL or `ocl-icd` package
  required; only your GPU vendor's OpenCL driver). Built against Ubuntu 22.04
  (glibc 2.35) for compatibility with current Ubuntu LTS and Debian stable.
- **Windows (`x86_64-pc-windows-gnu`)**: `.zip` archive with `lotus-miner-cli.exe`
  using the system `OpenCL.dll` provided by your GPU driver.
- **Checksums**: `SHA256SUMS` covers every release archive.

## Quick start

1. Download the archive for your platform and verify its checksum against `SHA256SUMS`.
2. Unpack the archive and follow the included one-page `README.md` to benchmark
   your GPU, mine through a pool, or mine solo against `lotusd`.

## Notes

- macOS (Apple Silicon) builds are not produced by CI yet because no macOS
  build agent is provisioned; macOS users can build locally from `miner/` with
  `python3 scripts/package.py`.
- OpenCL kernel execution requires an OpenCL-capable GPU driver. Use
  `--v2-device cpu` as a portable CPU fallback.
