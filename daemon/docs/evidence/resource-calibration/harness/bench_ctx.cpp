// Context-dependent VM costs for the Lotus V2 resource calibration (lotusd
// 080ad66f2c, exported read-only): per-transaction signing preparation,
// CHECKSIG with its signing preimage, introspection, ENFORCEOUTPUT per
// output and the OP_SUCCESS scan. Same TSV format as bench_cu:
//   name  ns_per_op(median of trials)  ns_min  reps  note
#include "vm.h"
#include "deferred_checks.h"
#include "signing.h"
#include "tagged_hash.h"
#include "transaction.h"

#include <secp256k1.h>
#include <secp256k1_extrakeys.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using namespace lotus::v2;
using Clock = std::chrono::steady_clock;

static volatile uint64_t g_sink = 0;

static void Row(const std::string &name, double med, double mn, uint64_t reps,
                const std::string &note = "") {
    std::printf("%s\t%.1f\t%.1f\t%llu\t%s\n", name.c_str(), med, mn,
                (unsigned long long)reps, note.c_str());
    std::fflush(stdout);
}

static void Bench(const std::string &name, const std::function<void()> &fn,
                  const std::string &note = "", double target_ms = 150) {
    fn();
    uint64_t reps = 1;
    for (;;) {
        auto t0 = Clock::now();
        for (uint64_t i = 0; i < reps; ++i) fn();
        double ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
        if (ms > target_ms / 4 || reps > (1ull << 30)) {
            reps = std::max<uint64_t>(1, uint64_t(reps * target_ms / std::max(ms, 1e-3)));
            break;
        }
        reps *= 4;
    }
    std::vector<double> per;
    for (int t = 0; t < 7; ++t) {
        auto t0 = Clock::now();
        for (uint64_t i = 0; i < reps; ++i) fn();
        per.push_back(std::chrono::duration<double, std::nano>(Clock::now() - t0).count() / reps);
    }
    std::sort(per.begin(), per.end());
    Row(name, per[per.size() / 2], per[0], reps, note);
}

static const VmProfile WIDE{8192, 64, 8192, 256, 256, 1048576, 64, 400000000};
static const TxProfile TP{256, 256, 8, 8192, 64, 8192, 64};

static VmCostProfile Cost() {
    VmCostProfile c;
    c.max_invocation_cost = 400000000;
    c.structural_byte_cost = 1;
    for (auto &op : c.opcode) op = {1, 1, 1};
    return c;
}

static Hash Fill(uint8_t b) { Hash h; h.fill(b); return h; }

static void PushBytes(VmBytes &s, const VmBytes &d) {
    if (d.size() <= 75) { s.push_back(uint8_t(d.size())); }
    else if (d.size() <= 255) { s.push_back(0x4c); s.push_back(uint8_t(d.size())); }
    else { s.push_back(0x4d); s.push_back(uint8_t(d.size())); s.push_back(uint8_t(d.size() >> 8)); }
    s.insert(s.end(), d.begin(), d.end());
}

// One spend of a coin locked to `script`, with `outputs` native outputs.
struct Fixture {
    Transaction tx;
    ResolvedCoins coins;
    ChainId chain{};
    std::unique_ptr<PreparedVmTransaction> prepared;
    VmBytes script;
    std::vector<VmBytes> args;

    Fixture(const VmBytes &s, std::vector<VmBytes> a, size_t outputs) : script(s), args(std::move(a)) {
        Input in;
        in.flags = 1;
        in.prev_txid = Fill(0x81);
        in.sequence = UINT32_MAX;
        in.witnesses = {BranchWitness{script, {}, args}};
        tx.inputs = {in};
        for (size_t i = 0; i < outputs; ++i) {
            Output o;
            o.value = 100000 + i;
            o.branches = {Fill(uint8_t(0xa0 + (i & 15)))};
            o.paths = {{0}};
            tx.outputs.push_back(o);
        }
        Output coin;
        coin.value = 10000000;
        coin.branches = {BranchLeaf(script)};
        coin.paths = {{0}};
        coins = {coin};
        Prepare();
    }
    void SetArgs(std::vector<VmBytes> a) {
        args = std::move(a);
        tx.inputs[0].witnesses[0].arguments = args;
        Prepare();
    }
    void Prepare() {
        prepared = std::make_unique<PreparedVmTransaction>();
        std::string err;
        if (prepared->PrepareChecked(tx, TP, chain, coins, Cost(), err) != SigningPreparationStatus::Ready)
            throw std::runtime_error("prepare: " + err);
    }
    VmResult Run(DeferredRecords *effects = nullptr) const {
        auto ctx = prepared->Invocation(0, 0);
        ctx.effects = effects;
        return EvaluateVmWithContext(script, args, WIDE, ctx);
    }
};

static void Time(const std::string &name, Fixture &f, const std::string &note = "", bool effects = false) {
    DeferredRecords rec;
    auto r = f.Run(effects ? &rec : nullptr);
    if (r.status != VmStatus::Success && r.status != VmStatus::AutomaticSuccess) {
        Row("ctx/" + name, -1, -1, 0, "FAILED: " + r.error);
        return;
    }
    Bench("ctx/" + name, [&] {
        DeferredRecords e;
        auto x = f.Run(effects ? &e : nullptr);
        g_sink += x.final_stack.size();
    }, note);
}

int main() {
    std::printf("# name\tns_median\tns_min\treps\tnote\n");
    secp256k1_context *ctx = secp256k1_context_create(SECP256K1_CONTEXT_NONE);
    std::array<uint8_t, 32> sk{};
    for (size_t i = 0; i < 32; ++i) sk[i] = uint8_t(7 + i);
    secp256k1_keypair kp;
    if (!secp256k1_keypair_create(ctx, &kp, sk.data())) return 1;
    secp256k1_xonly_pubkey xpk;
    secp256k1_keypair_xonly_pub(ctx, &xpk, nullptr, &kp);
    VmBytes key(32);
    secp256k1_xonly_pubkey_serialize(ctx, key.data(), &xpk);

    // Baseline under context: ONE with one argument dropped.
    {
        Fixture f({0x79, 0x4e}, {VmBytes(16, 1)}, 2);
        Time("baseline_drop_one", f, "EvaluateVmWithContext, 1-in/2-out, DROP ONE");
    }
    // Type-1 payment: PUSH32(key) CHECKSIG, 64-byte signature, mode 0.
    for (size_t outputs : {2, 256}) {
        VmBytes script;
        PushBytes(script, key);
        script.push_back(0xbb);
        Fixture f(script, {VmBytes(64, 0)}, outputs);
        Hash msg;
        std::string err;
        if (!SigningMessage(f.prepared->Signing(), 0, 0, 0, std::nullopt, msg, err)) return 2;
        std::vector<uint8_t> sig;
        std::array<uint8_t, 32> aux{};
        if (!SignBip340Message(sk, msg, 0, aux, sig, err)) return 3;
        f.SetArgs({VmBytes(sig.begin(), sig.end())});
        Hash again;
        SigningMessage(f.prepared->Signing(), 0, 0, 0, std::nullopt, again, err);
        if (again != msg) Row("ctx/checksig_message_changed", -1, -1, 0, "signature commits to its own witness");
        const auto o = std::to_string(outputs);
        Time("checksig_type1_out" + o, f, "PUSH32 CHECKSIG with sighash mode 0, prepared tx");
        Bench("ctx/prepare_1in_" + o + "out", [&] {
            PreparedVmTransaction p;
            std::string e;
            g_sink += int(p.PrepareChecked(f.tx, TP, f.chain, f.coins, Cost(), e));
        }, "PreparedVmTransaction::PrepareChecked: identities, roots, field sizes");
        // SIGHASH alone, all three modes the input allows.
        Fixture h({0x00, 0xc2, 0x79, 0x4e}, {}, outputs);
        Time("sighash_mode0_out" + o, h, "N(0) SIGHASH DROP ONE");
    }
    // Introspection: 64 repetitions of <index> OP DROP, then ONE.
    struct Intro { const char *name; std::vector<uint8_t> body; };
    const std::vector<Intro> intro = {
        {"outputvalue", {0x00, 0xe1, 0x79}},
        {"outputrecord", {0x00, 0xe7, 0x79}},
        {"utxooutput", {0x00, 0xdc, 0x79}},
        {"utxovalue", {0x00, 0xd6, 0x79}},
        {"txoutputcount", {0xca, 0x79}},
        {"txid", {0xce, 0x79}},
    };
    for (size_t outputs : {2, 256}) {
        for (const auto &it : intro) {
            VmBytes s;
            for (int i = 0; i < 64; ++i) s.insert(s.end(), it.body.begin(), it.body.end());
            s.push_back(0x4e);
            Fixture f(s, {}, outputs);
            Time(std::string("intro64_") + it.name + "_out" + std::to_string(outputs), f, "64 x (op DROP)");
        }
        // TXTOKENBALANCE for native XPI.
        VmBytes s;
        for (int i = 0; i < 64; ++i) {
            PushBytes(s, VmBytes(32, 0));
            s.insert(s.end(), {0xec, 0x72});
        }
        s.push_back(0x4e);
        Fixture f(s, {}, outputs);
        Time("intro64_txtokenbalance_out" + std::to_string(outputs), f, "64 x (PUSH32 TXTOKENBALANCE 2DROP)");
    }
    // ENFORCEOUTPUT with the all-default template (matches every native,
    // stateless output), claim 0, over 1, 16 and 256 outputs.
    for (size_t outputs : {1, 16, 256}) {
        VmBytes tmpl{0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00};  // mode, branch_count, mask, stack_mask, state, output
        VmBytes s;
        PushBytes(s, tmpl);
        PushBytes(s, VmBytes(16, 0));
        s.push_back(0xeb);
        s.push_back(0x4e);
        Fixture f(s, {}, outputs);
        Time("enforceoutput_any_out" + std::to_string(outputs), f, "default template, every output matches", true);
    }
    // OP_SUCCESS scan: a script of n bytes of DROP ending in a success pair.
    for (size_t n : {64, 1024, 8192}) {
        VmBytes s(n - 2, 0x79);
        s.push_back(0xff);
        s.push_back(0x00);
        Fixture f(s, {}, 2);
        Time("success_scan_" + std::to_string(n), f, "n-2 DROP bytes then ff00", false);
        // Same bytes executed as ordinary code would underflow; compare with a
        // pushed-data script of the same length (scan must skip push payloads).
        VmBytes p;
        PushBytes(p, VmBytes(n - 5, 0x79));
        p.push_back(0xff);
        p.push_back(0x00);
        Fixture g(p, {}, 2);
        Time("success_scan_push_" + std::to_string(n), g, "one push of n-5 bytes then ff00", false);
    }
    std::printf("# sink %llu\n", (unsigned long long)g_sink);
}
