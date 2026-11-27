// Coin-lookup cost in the libmdbx build lotusd vendors (080ad66f2c).
// Builds an N-coin table (36-byte outpoint key, 100-byte value), then times
// random point reads in one read transaction. The file sits in the OS page
// cache after the build, so this is the warm (CPU + memory) cost, not a cold
// SSD read. Usage: bench_mdbx <dir> <n_coins>
#include "mdbx.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>
#include <vector>

using Clock = std::chrono::steady_clock;

static void Check(int rc, const char *what) {
    if (rc != MDBX_SUCCESS) {
        std::fprintf(stderr, "%s: %s\n", what, mdbx_strerror(rc));
        std::exit(1);
    }
}

static void Key(uint64_t i, uint8_t *k) {
    // Spread keys like hashed outpoints.
    uint64_t x = i * 0x9e3779b97f4a7c15ull;
    for (int b = 0; b < 36; ++b) {
        x ^= x >> 29; x *= 0xbf58476d1ce4e5b9ull; x ^= x >> 32;
        k[b] = uint8_t(x);
    }
}

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    const std::string dir = argv[1];
    const uint64_t n = std::strtoull(argv[2], nullptr, 10);
    MDBX_env *env;
    Check(mdbx_env_create(&env), "create");
    Check(mdbx_env_set_maxdbs(env, 4), "maxdbs");
    Check(mdbx_env_set_geometry(env, -1, -1, intptr_t(64) << 30, intptr_t(256) << 20, -1, -1), "geometry");
    Check(mdbx_env_open(env, dir.c_str(), MDBX_NOSUBDIR | MDBX_SAFE_NOSYNC | MDBX_NORDAHEAD, 0644), "open");
    MDBX_dbi dbi;
    uint8_t k[36], val[100];
    std::memset(val, 0x5a, sizeof val);
    auto t0 = Clock::now();
    for (uint64_t start = 0; start < n; start += 1000000) {
        MDBX_txn *w;
        Check(mdbx_txn_begin(env, nullptr, MDBX_TXN_READWRITE, &w), "wbegin");
        Check(mdbx_dbi_open(w, "coins", MDBX_CREATE, &dbi), "dbi");
        for (uint64_t i = start; i < std::min(n, start + 1000000); ++i) {
            Key(i, k);
            MDBX_val mk{k, 36}, mv{val, 100};
            Check(mdbx_put(w, dbi, &mk, &mv, MDBX_UPSERT), "put");
        }
        Check(mdbx_txn_commit(w), "commit");
    }
    double build_s = std::chrono::duration<double>(Clock::now() - t0).count();
    std::printf("mdbx/build_per_coin_%llu\t%.1f\t%.1f\t%llu\tupsert, 1M per txn, SAFE_NOSYNC\n",
                (unsigned long long)n, build_s * 1e9 / n, build_s * 1e9 / n, (unsigned long long)n);
    MDBX_txn *r;
    Check(mdbx_txn_begin(env, nullptr, MDBX_TXN_RDONLY, &r), "rbegin");
    std::mt19937_64 rng(7);
    const uint64_t q = 2000000;
    std::vector<double> per;
    uint64_t found = 0;
    for (int t = 0; t < 5; ++t) {
        auto s0 = Clock::now();
        for (uint64_t j = 0; j < q; ++j) {
            Key(rng() % n, k);
            MDBX_val mk{k, 36}, mv;
            found += mdbx_get(r, dbi, &mk, &mv) == MDBX_SUCCESS;
        }
        per.push_back(std::chrono::duration<double, std::nano>(Clock::now() - s0).count() / q);
    }
    std::sort(per.begin(), per.end());
    std::printf("mdbx/random_get_warm_%llu\t%.1f\t%.1f\t%llu\tfound=%llu; page-cache resident\n",
                (unsigned long long)n, per[2], per[0], (unsigned long long)q,
                (unsigned long long)found);
    mdbx_txn_abort(r);
    MDBX_envinfo info;
    mdbx_env_info_ex(env, nullptr, &info, sizeof info);
    std::printf("# file bytes %llu\n", (unsigned long long)info.mi_geo.current);
    mdbx_env_close(env);
}
