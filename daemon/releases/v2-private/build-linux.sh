#!/bin/sh
# Run offline in the locked Linux toolchain, with source mounted at /test/src.
set -eu
export LC_ALL=C
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/test/src
if [ "$#" -ne 2 ]; then
    echo "usage: $0 full-source-commit full-source-tree" >&2
    exit 2
fi
test "$(dpkg --print-architecture)" = amd64
test "$(git -C /test/src rev-parse HEAD)" = "$1"
test "$(git -C /test/src rev-parse 'HEAD^{tree}')" = "$2"
test -z "$(git -C /test/src status --porcelain)"
cmake -S /test/src -B /test/build -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_WALLET=OFF \
    -DBUILD_CHRONIK=ON -DCHRONIK_IMPLEMENTATION=native \
    -DBUILD_CHRONIK_PLUGINS=OFF -DCHRONIK_NATIVE_MDBX=ON
cmake --build /test/build --target lotusd lotus-cli --parallel 4
cd /test/build/src
sha256sum lotusd lotus-cli
