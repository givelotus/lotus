#!/bin/sh
# Run offline in the locked Linux toolchain, with source mounted at /test/src.
set -eu
export LC_ALL=C
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/test/src
if [ "$#" -ne 3 ]; then
    echo "usage: $0 full-source-commit full-source-tree seeder-sha256" >&2
    exit 2
fi
test "$(dpkg --print-architecture)" = amd64
cd /test/src
test "$(git rev-parse HEAD)" = "$1"
test "$(git rev-parse 'HEAD^{tree}')" = "$2"
git --no-optional-locks diff --cached --quiet HEAD --
index_dir=$(mktemp -d)
trap 'rm -rf "$index_dir"' EXIT
export GIT_INDEX_FILE="$index_dir/index"
git read-tree HEAD
git -c core.fileMode=true -c core.ignoreStat=false update-index --really-refresh
test -z "$(git -c core.fileMode=true status --porcelain --untracked-files=all)"
cmake -S /test/src -B /test/build -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_WALLET=OFF -DBUILD_SEEDER=ON \
    -DBUILD_CHRONIK=ON -DCHRONIK_IMPLEMENTATION=native \
    -DBUILD_CHRONIK_PLUGINS=OFF -DCHRONIK_NATIVE_MDBX=ON
cmake --build /test/build --target lotusd lotus-cli lotus-seeder --parallel 4
cd /test/build/src
sha256sum lotusd lotus-cli lotus-seeder
printf '%s  lotus-seeder\n' "$3" | sha256sum --strict -c -
timeout --kill-after=2 10 ./lotus-seeder --help > /test/build/seeder-help.txt
