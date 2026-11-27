# Private V2 release qualification

This checkpoint prepares a development build for the wallet and explorer. The generated registry selects the private regtest. The development launch profile still needs its own approval, genesis, concrete address prefix and RPC selector. Browser Connect signing remains disabled. Runtime qualification and the ABC rebase use independent source revisions.

## Source revisions

| Role | Commit | Tree |
| --- | --- | --- |
| Registry's measured wallet baseline | `0464de78596d78db30c769b09f7241ad15a99eb5` | `a304ef76fb0082c41de5e3339a88879aa14f823e` |
| Private Lotus Linux compatibility candidate | `d213ff990312acf30d9ed3a36b4845f2c23fa418` | `ae3078219db6d8990ff34d0dea25cb396cb8fe00` |
| Current committed V2 gitlink | `666033be0e222e84e845ec129e22f1597f7d3b75` | `05d8896c34c604b761a82ebfbbfe7f7fcf97afe3` |
| Current committed shared gitlink | `578f015bdf8412fd1338bff26faa9f7d1b1f5cf0` | `36fe0013dbcb663463d3690bc083e4611ce776c4` |
| ABC upstream master evaluated Nov 26 Pacific | `c201a6b551185f38e5adbcd57f96c7c66af15004` | `77b2fc9cf9b0569580ec67ffa81dedf00109e742` |

The two portable-header changes apply to Lotus-specific V2 code in the daemon repository. They add `<functional>`, `<cstring>`, and `<string_view>` for declarations used by the signing header, commitment, sparse state and tagged-hash implementation. Debian GCC 12 failed at the missing `std::function` declaration in the parent. The private branch is `review/linux-native-chronik` in this review checkout's `daemon/lotusd`. The compatibility bundle requires the wallet baseline as its prerequisite. The two source commits preserve that baseline's ancestry. The registered V2 gitlink and wallet baseline differ across 523 files; their merge base is `1fb7db17c176cdea8a2c60d887891589382ee4e3`.

`make -C daemon setup SERIES=all` and `make -C daemon source-verify` passed all six series in the clean review checkout, including the three published branch checks. `make -C daemon source-plan SERIES=v2 PLAN_ARGS=--commits` enumerated 416 shared inputs and 177 V2 inputs. An independent fetch of the exact upstream commit yielded 391 ahead and zero behind the committed ABC base. Follow the [two-tier rebase and per-commit ledger](../../../web/lotus-net/review/abc-rebase.md) on a separate integration branch. Gate pins on tree equality, commit disposition and the replay, RPC, Chronik, wallet and functional checks. Retain the V1 source and tags independently.

## macOS checkpoint

The original Mac daemon and CLI booted a fresh peer-disabled volume, mined a block, stopped cleanly, reopened the same volume and matched both Chronik anchors and the same block-1 checkpoint. Five negative checks covered the wrong block, obsolete and cross-network identifiers, stopped services and a fresh-chain reset. The archive built twice identically from the measured executable pair. These local arm64 executables use Homebrew OpenSSL 4, zstd, protobuf and Abseil. Packaging reproducibility covers the archive from these exact executables. See the [exact hashes and receipt](macos-review.json).

## Linux qualification status

The November 26 private build window ended at 23:08 Pacific. Across 243 memory samples, this host had 7–11 GiB available. The established daemon build threshold is 12 GiB. The repaired source passed the GCC preprocessor check for the previously absent standard header. The complete amd64 ELF pair, runtime image, Linux persistent-volume restart and independent ELF reproduction remain unqualified. The admission receipt is `~/repos/lotus-release-artifacts/v2/linux-admission.json`, SHA-256 `10018de88d69746eb75eaad280b3574c619ebe0e33b984307cbf56560c4ebca4`. The V2 worker exited and released its place for V1.

## Repeat the Linux qualification

Provision the exact amd64 compiler image and candidate bundle from the private evidence directory. The toolchain image is `sha256:d677016a1336b89965ef8047b36f753ae8ecc6be68a7cacc0aeeb9f3833101b7`. The base is Debian bookworm amd64 at `sha256:a3bba7dc7dbcc1f37c2856c51fc9a7fac96608f50cb87b1b4e4d8b8c85ae988e`. The private evidence directory is `~/repos/lotus-snowstorm-wt/scratch/lotus-v2-linux-release-20261126/artifacts`. The following inputs have been independently verified.

| File | SHA-256 |
| --- | --- |
| `lotusd-linux-compat-v2.bundle` | `04f9d90fd591309e51c73eda5d0a97e1c1941ac0bbce1a107ea580438bfa27ab` |
| `bookworm-amd64-toolchain.tar` | `b06d66dc9faa136e3728a5ac34e80ff04134824c4ef3b1e6b66e0b82911bc472` |
| `toolchain-packages.tsv` | `87eb6d49ccc6a8712964896bfcb7b6b8685aaa1c8d58dd2bb9ce799891c924d5` |

The local OCI archive includes the compiler, build tools, headers and runtime libraries. Its manifest, config and both layer blobs passed independent digest verification. Import the archive with `docker load -i "$artifacts/bookworm-amd64-toolchain.tar"` on the private build host. Use an isolated source checkout with its own Git metadata and a new build directory. The offline build verifies the full source commit, tree and clean status before CMake runs. GCC 12.2 builds the Release daemon and CLI with in-process native Chronik and MDBX. Keep paths inside the compiler at `/test/src` and `/test/build`.

```sh
lane="$PWD/daemon/releases/v2-private"
git -C "$src" bundle verify "$artifacts/lotusd-linux-compat-v2.bundle"
git -C "$src" fetch --no-tags "$artifacts/lotusd-linux-compat-v2.bundle" refs/heads/review/linux-native-chronik
git -C "$src" switch --detach d213ff990312acf30d9ed3a36b4845f2c23fa418
toolchain=$(cat "$artifacts/toolchain-image-id")
docker image inspect "$toolchain" --format '{{.Os}}/{{.Architecture}} {{.Id}}'
docker run --rm --pull=never --platform linux/amd64 --network none --cpus=4 --memory=8g \
  --mount "type=bind,src=$src,dst=/test/src,readonly" \
  --mount "type=bind,src=$build,dst=/test/build" \
  --mount "type=bind,src=$lane/build-linux.sh,dst=/build-linux.sh,readonly" \
  "$toolchain" sh /build-linux.sh d213ff990312acf30d9ed3a36b4845f2c23fa418 ae3078219db6d8990ff34d0dea25cb396cb8fe00
```

On the shared Mac wrap heavy commands in the existing machine lock and memguard, after the 12 GiB available-memory gate. To package measured binaries, run `package.py build.json bin-dir source/COPYING new-archive.tar.gz` twice with separate output paths and compare. The private image build context contains exactly `lotusd`, `lotus-cli`, and their `SHA256SUMS`. The runtime uses numeric UID 65534 and one writable data mount at `/data/lotus`. Stop with RPC `stop` and wait for exit. Use an independently configured backup for production data.

`restart-image.sh build.json new-receipts` checks the image digest and both ELF hashes, creates a Docker volume, runs an isolated regtest and reads both RPC and Chronik inside the container's loopback namespace. It mines block 1, removes the stopped container, starts a second instance with the same volume and compares its identity receipt byte for byte. The receipt directory records both container IDs and the allocated volume. The default deployment image starts no public listener when run with the flags from this gate. The existing [identity smoke](../../../docs/lotus-v2/tools/smoke_network_identity.sh) also covers reset and negative cases. Its optional fourth argument admits a distinct source revision only after matching both executable SHA-256 values and the selected profile in the reviewed manifest.
