#!/bin/sh
# Builds bench_cu, bench_ctx, bench_disk and bench_mdbx against a read-only
# export of lotusd 080ad66f2c.
#
#   EXPORT=<scratch dir>; mkdir -p $EXPORT/src080
#   git -C daemon/lotusd archive 080ad66f2c src/lotus_v2 src/secp256k1/include \
#       src/util/parallel_range.h src/threadsafety.h src/crypto src/compat \
#       src/attributes.h src/span.h src/support src/leveldb/include \
#       src/leveldb/helpers | tar -x -C $EXPORT/src080
#   SRC=$EXPORT/src080/src OUT=$EXPORT/bench sh build.sh
#
# Links libsecp256k1 and the Bitcoin crypto libraries from an existing V2 build
# (V2, default daemon/.build/v2) and OpenSSL (OSSL). Same -O2 as the daemon's
# RelWithDebInfo build. Run the binaries under the shared heavy lock.
set -e
H=$(cd "$(dirname "$0")" && pwd)
: "${SRC:?set SRC to the exported src directory}"
: "${OUT:?set OUT to a scratch output directory}"
V2=${V2:-/Users/shammah/repos/lotus/daemon/.build/v2}
OSSL=${OSSL:-/opt/homebrew/Cellar/openssl@4/4.0.3}
INC="-I$SRC/lotus_v2 -I$SRC -I$SRC/leveldb/include -I$H/shim -I$SRC/secp256k1/include -I$OSSL/include -I/opt/homebrew/include"
CXX="clang++ -std=c++20 -O2 -DNDEBUG"
mkdir -p $OUT/obj
for f in vm vm_simulation commitment field_size tagged_hash output signing deferred_checks header sparse_state incremental_utxo transaction; do
  [ "$(jobs -r | wc -l)" -ge 4 ] && wait
  $CXX -c $SRC/lotus_v2/$f.cpp $INC -o $OUT/obj/$f.o &
done
for f in blake3 blake3_dispatch blake3_portable blake3_neon; do
  [ "$(jobs -r | wc -l)" -ge 4 ] && wait
  clang -O3 -c $SRC/lotus_v2/vendor/blake3/$f.c -DBLAKE3_NO_SSE2 -DBLAKE3_NO_SSE41 -DBLAKE3_NO_AVX2 -DBLAKE3_NO_AVX512 -DBLAKE3_USE_NEON=1 -o $OUT/obj/$f.o &
done
wait
$CXX $H/bench_cu.cpp $OUT/obj/*.o $INC $V2/src/secp256k1/libsecp256k1.a $V2/src/crypto/libcrypto.a \
  $V2/src/crypto/libcrypto_arm_shani.a -L$OSSL/lib -lcrypto -Wl,-rpath,$OSSL/lib -o $OUT/bench_cu
clang -std=c11 -O3 -DNDEBUG -DMDBX_BUILD_SHARED_LIBRARY=0 '-DMDBX_BUILD_FLAGS="-O3 -DNDEBUG"' -w \
  -c $SRC/lotus_v2/vendor/libmdbx/mdbx.c -o $OUT/obj_mdbx.o
clang++ -std=c++20 -O2 -DNDEBUG $H/bench_mdbx.cpp $OUT/obj_mdbx.o -I$SRC/lotus_v2/vendor/libmdbx -o $OUT/bench_mdbx
$CXX $H/bench_ctx.cpp $OUT/obj/*.o $INC $V2/src/secp256k1/libsecp256k1.a $V2/src/crypto/libcrypto.a \
  $V2/src/crypto/libcrypto_arm_shani.a -L$OSSL/lib -lcrypto -Wl,-rpath,$OSSL/lib -o $OUT/bench_ctx
# The disk store also links the vendored libmdbx and the V2 build's LevelDB.
$CXX -c $SRC/lotus_v2/disk_state.cpp $INC -o $OUT/obj_disk_state.o
$CXX $H/bench_disk.cpp $OUT/obj_disk_state.o $OUT/obj_mdbx.o $OUT/obj/*.o $INC $V2/src/leveldb/libleveldb.a \
  $V2/src/secp256k1/libsecp256k1.a $V2/src/crypto/libcrypto.a $V2/src/crypto/libcrypto_arm_shani.a \
  -L$OSSL/lib -lcrypto -Wl,-rpath,$OSSL/lib -o $OUT/bench_disk
