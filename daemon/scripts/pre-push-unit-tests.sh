#!/usr/bin/env bash
# pre-push hook for daemon/lotusd: refuse to publish main or a tag unless the
# C++ unit tests have passed on exactly the tree being pushed.
#
# Install with `make -C daemon install-hooks`.
#
# A pass is recorded by tree hash in <git-dir>/unit-tests-passed, so a commit
# is tested once and `-s ours` bridge merges (same tree) need no rerun. When
# the pushed tree has no recorded pass, the hook builds and runs the tests
# itself, which it can only do when that tree is the clean checked-out HEAD.
set -euo pipefail

top=$(git rev-parse --show-toplevel)
record="$(git rev-parse --absolute-git-dir)/unit-tests-passed"
build="${LOTUSD_TEST_BUILD_DIR:-$top/../.build/v2}"
zero=0000000000000000000000000000000000000000

refuse() {
    echo "pre-push: REFUSED: $*" >&2
    exit 1
}

run_unit_tests() {
    local tree=$1
    [ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] ||
        refuse "tree ${tree:0:12} has no recorded unit-test pass and is not HEAD; check it out and push again."
    [ -z "$(git status --porcelain --untracked-files=no)" ] ||
        refuse "working tree has uncommitted changes, so the build would not match the pushed commit."
    [ -f "$build/build.ninja" ] ||
        refuse "no configured build in $build (set LOTUSD_TEST_BUILD_DIR)."

    echo "pre-push: building and running unit tests for tree ${tree:0:12} in $build" >&2
    ninja -C "$build" test_bitcoin test_chronik_native >&2 </dev/null ||
        refuse "unit test build failed."
    local log
    log=$(mktemp -t lotusd-unit-tests.XXXXXX)
    for bin in src/test/test_bitcoin chronik/native/test_chronik_native; do
        if ! "$build/$bin" >"$log" 2>&1 </dev/null; then
            grep -E 'error: in|Assertion|failures? (is|are) detected' "$log" | head -20 >&2 || true
            refuse "$bin failed; full log: $log"
        fi
    done
    rm -f "$log"
    echo "$tree" >>"$record"
    echo "pre-push: unit tests passed for tree ${tree:0:12}" >&2
}

while read -r _local_ref local_sha remote_ref _remote_sha; do
    [ "$local_sha" = "$zero" ] && continue
    case "$remote_ref" in
        refs/heads/main | refs/tags/*) ;;
        *) continue ;;
    esac
    tree=$(git rev-parse "$local_sha^{tree}")
    if [ -f "$record" ] && grep -qx "$tree" "$record"; then
        continue
    fi
    run_unit_tests "$tree"
done
