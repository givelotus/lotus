#!/bin/sh
# Writes bench_cu.tsv, bench_ctx.tsv, bench_disk.tsv and bench_mdbx.tsv next
# to this directory. OUT is the
# build.sh output directory. Run under the shared heavy lock, with nothing
# else heavy running.
E=$(cd "$(dirname "$0")/.." && pwd)
: "${OUT:?set OUT to the build.sh output directory}"
hdr() {
  echo "# $1 run $(date -u +%FT%TZ)"
  echo "# host: $(sysctl -n machdep.cpu.brand_string), $(sysctl -n hw.ncpu) cores ($(sysctl -n hw.perflevel0.physicalcpu) super + $(sysctl -n hw.perflevel1.physicalcpu) performance), $(( $(sysctl -n hw.memsize) / 1073741824 )) GiB, macOS $(sw_vers -productVersion)"
  echo "# source: lotusd 080ad66f2c src/lotus_v2 (git archive), $(clang --version | head -1), -O2 -DNDEBUG; libsecp256k1 + bitcoin crypto libs from daemon/.build/v2; OpenSSL 4.0.3"
  echo "# load before: $(uptime | sed 's/.*load/load/')"
}
{ hdr bench_cu; "$OUT/bench_cu" all; echo "# load after: $(uptime | sed 's/.*load/load/')"; } > $E/bench_cu.tsv 2>&1
D=$OUT/mdbx-data; mkdir -p $D
{ hdr bench_mdbx; for n in 1000000 10000000; do rm -f $D/db $D/db-lck; "$OUT/bench_mdbx" $D/db $n; done; rm -rf $D; echo "# load after: $(uptime | sed 's/.*load/load/')"; } > $E/bench_mdbx.tsv 2>&1
{ hdr bench_ctx; "$OUT/bench_ctx"; echo "# load after: $(uptime | sed 's/.*load/load/')"; } > $E/bench_ctx.tsv 2>&1
D=$OUT/disk-data
{ hdr bench_disk; for n in 1000000; do rm -rf $D; mkdir -p $D; "$OUT/bench_disk" $D/home $n 100000; done; rm -rf $D; echo "# load after: $(uptime | sed 's/.*load/load/')"; } > $E/bench_disk.tsv 2>&1
