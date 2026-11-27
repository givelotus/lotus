// State-tree update cost in the disk-backed store lotusd 080ad66f2c ships
// (DiskStateStore over the bundled LevelDB, generic mode, default options
// except max_pending_bytes). Builds a store of `base` coins, then times
// block-sized transactions: each erases `k` existing coins and inserts `k`
// new ones, then commits (root, node writes, one sync batch). The store's
// path updates run on one thread. Usage: bench_disk <dir> <base> <k>
#include "disk_state.h"
#include "tagged_hash.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

using namespace lotus::v2;
using Clock = std::chrono::steady_clock;

static Coin MakeCoin(uint64_t i) {
    Coin c;
    Hash id{};
    for (int b = 0; b < 8; ++b) id[b] = uint8_t(i >> (8 * b));
    id[31] = uint8_t(i * 2654435761u);
    c.outpoint = Outpoint{TaggedHash(HashDomain::Utxo, id), uint32_t(i & 3)};
    c.output.value = 1000000 + i;
    c.output.branches = {id};
    c.output.paths = {{0}};
    c.creation_height = 10;
    return c;
}

static DiskStateMetadata Meta(uint64_t n) {
    DiskStateMetadata m;
    for (int b = 0; b < 8; ++b) m.tip[b] = uint8_t(n >> (8 * b));
    m.header = {1, 2, 3};
    m.monetary = {4, 5, 6};
    m.auxiliary = {7, 8, 9};
    return m;
}

static void Ok(bool ok, const DiskStateError &e, const char *what) {
    if (!ok) { std::fprintf(stderr, "%s: %s\n", what, e.message.c_str()); std::exit(1); }
}

int main(int argc, char **argv) {
    if (argc < 4) return 2;
    const std::string dir = argv[1];
    const uint64_t base = std::strtoull(argv[2], nullptr, 10);
    const uint64_t k = std::strtoull(argv[3], nullptr, 10);
    DiskStateOptions opt;
    opt.identity[0] = 1;
    opt.profile_digest[0] = 2;
    opt.max_pending_bytes = size_t(4) << 30;
    DiskStateStore store;
    DiskStateError err;
    uint64_t tip = 0;
    Ok(DiskStateStore::Open(dir, opt, Meta(tip), store, err), err, "open");
    auto t0 = Clock::now();
    const uint64_t chunk = 200000;
    for (uint64_t s = 0; s < base; s += chunk) {
        DiskStateTransaction tx;
        Ok(store.Begin(tx, err), err, "begin");
        for (uint64_t i = s; i < std::min(base, s + chunk); ++i) Ok(tx.Insert(MakeCoin(i), err), err, "insert");
        Ok(tx.Commit(Meta(++tip), err), err, "commit");
    }
    const double build = std::chrono::duration<double>(Clock::now() - t0).count();
    std::printf("disk/build_per_coin_%llu\t%.1f\t%.1f\t%llu\tinsert-only, %llu per commit\n",
                (unsigned long long)base, build * 1e9 / base, build * 1e9 / base,
                (unsigned long long)base, (unsigned long long)chunk);
    std::fflush(stdout);
    uint64_t next_new = base, next_old = 0;
    std::vector<double> per, commit_share;
    DiskStateStats last{};
    for (int t = 0; t < 5; ++t) {
        auto s0 = Clock::now();
        DiskStateTransaction tx;
        Ok(store.Begin(tx, err), err, "begin");
        for (uint64_t j = 0; j < k; ++j) {
            Ok(tx.Erase(MakeCoin(next_old++).outpoint, err), err, "erase");
            Ok(tx.Insert(MakeCoin(next_new++), err), err, "insert");
        }
        auto s1 = Clock::now();
        last = tx.Stats();
        Ok(tx.Commit(Meta(++tip), err), err, "commit");
        auto s2 = Clock::now();
        per.push_back(std::chrono::duration<double, std::nano>(s2 - s0).count() / (2 * k));
        commit_share.push_back(std::chrono::duration<double, std::nano>(s2 - s1).count() / (2 * k));
    }
    std::vector<double> sorted = per;
    std::sort(sorted.begin(), sorted.end());
    std::sort(commit_share.begin(), commit_share.end());
    std::printf("disk/update_per_key_%llu\t%.1f\t%.1f\t%llu\t%llu erases + %llu inserts per commit; commit share median %.1f ns/key; database_reads %llu for the last block (%.2f per key)\n",
                (unsigned long long)base, sorted[2], sorted[0], (unsigned long long)(2 * k),
                (unsigned long long)k, (unsigned long long)k, commit_share[2],
                (unsigned long long)last.database_reads, double(last.database_reads) / (2 * k));
}

// CommitFinalizedOverlay is not exercised; these keep the link closed.
#include "mempool_overlay.h"
namespace lotus::v2 {
std::vector<Outpoint> MempoolOverlayLayer::GetNetErasedOutpoints() const { std::abort(); }
std::vector<Coin> MempoolOverlayLayer::GetNetInsertedCoins() const { std::abort(); }
} // namespace lotus::v2
